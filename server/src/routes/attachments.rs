//! Attachment upload/download against the content-addressable store
//! (port of `app/routers/attachments.py`).

use axum::extract::{DefaultBodyLimit, Multipart, Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::Value;
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, scoped_member};
use crate::error::{ApiError, ApiResult};
use crate::model::{self, get_opt, get_s};
use crate::routes::records::{attachment_json, record_scoped_row};
use crate::validate::path_uuid;
use crate::{SharedState, crypto, storage};

const MAX_ATTACHMENT_FILES: usize = 20;
/// Upload tier (MAX_UPLOAD_SIZE_MB in the Python middleware).
const MAX_UPLOAD_BYTES: usize = 500 * 1024 * 1024;

pub fn router() -> Router<SharedState> {
    Router::new()
        .route(
            "/members/{member_id}/records/{record_id}/attachments",
            post(upload_attachments).layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES)),
        )
        .route("/attachments/{attachment_id}/download", get(download))
        .route("/attachments/{attachment_id}/preview", get(preview))
        .route("/attachments/{attachment_id}/thumbnail", get(thumbnail))
        .route("/attachments/{attachment_id}/pages/{page_number}", get(page))
}

/// ASCII fallback + RFC 5987 form, safe for any stored name.
fn content_disposition(filename: &str) -> String {
    let mut ascii: String = filename.chars().filter(|c| c.is_ascii() && *c != '"' && *c != '\\').collect();
    ascii = ascii.chars().map(|c| if c.is_ascii_graphic() || c == ' ' { c } else { '_' }).collect();
    if ascii.is_empty() {
        ascii = "download".into();
    }
    let quoted: String = filename
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"_.-~/".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{quoted}")
}

async fn upload_attachments(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, record_id)): Path<(String, String)>,
    mut multipart: Multipart,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let record = record_scoped_row(&state, &user, &member_id, &record_id).await?;
    let rid = get_s(&record, "id");
    let mut files: Vec<(Option<String>, String, Vec<u8>)> = Vec::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, format!("Invalid multipart body: {e}")))?
    {
        if field.name() != Some("files") {
            continue;
        }
        let name = field.file_name().map(String::from);
        let mime = field.content_type().unwrap_or("application/octet-stream").to_string();
        let data = field
            .bytes()
            .await
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, format!("Invalid multipart body: {e}")))?;
        files.push((name, mime, data.to_vec()));
    }
    if files.is_empty() {
        return Err(ApiError::Validation(vec![crate::error::err_entry(
            "missing",
            &[serde_json::json!("body"), serde_json::json!("files")],
            "Field required",
            &Value::Null,
        )]));
    }
    if files.len() > MAX_ATTACHMENT_FILES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("At most {MAX_ATTACHMENT_FILES} files per request"),
        ));
    }
    let root = state.cfg.storage_path.clone();
    let mut created_ids: Vec<String> = Vec::new();
    for (name, mime, data) in files {
        let (st, root2) = (state.clone(), root.clone());
        let max_mb = state.cfg.max_file_size_mb;
        let stored = tokio::task::spawn_blocking(move || storage::save_bytes(&root2, &st.cipher, &data, &mime, max_mb))
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))??;
        let existing: Option<String> =
            sqlx::query_scalar("SELECT id FROM attachments WHERE record_id = ? AND content_hash = ? LIMIT 1")
                .bind(&rid)
                .bind(&stored.content_hash)
                .fetch_optional(&state.pool)
                .await?;
        if let Some(id) = existing {
            // Same file already attached to this record.
            created_ids.push(id);
            continue;
        }
        let id = crypto::uuid_hex();
        let original = name.filter(|n| !n.is_empty()).unwrap_or_else(|| format!("file{}", stored.ext));
        let mut conn = state.pool.acquire().await?;
        model::insert(
            &mut conn,
            "attachments",
            vec![
                ("id", id.clone().into()),
                ("record_id", rid.clone().into()),
                ("file_path", stored.rel_path.into()),
                ("content_hash", stored.content_hash.into()),
                ("file_size", stored.size.into()),
                ("mime", stored.mime.into()),
                ("original_name", state.cipher.encrypt_opt(Some(&original)).into()),
                ("encrypted", true.into()),
            ],
        )
        .await?;
        created_ids.push(id);
    }
    let mut out = Vec::new();
    let mut conn = state.pool.acquire().await?;
    for id in created_ids {
        if let Some(row) = model::fetch_by_id(&mut conn, "attachments", &id).await? {
            out.push(attachment_json(&state, &row));
        }
    }
    Ok((StatusCode::CREATED, Json(Value::Array(out))))
}

/// The attachment, scoped through its record's member.
async fn attachment_scoped(state: &SharedState, user: &User, raw_id: &str) -> ApiResult<SqliteRow> {
    let id = path_uuid("attachment_id", raw_id)?;
    let mut conn = state.pool.acquire().await?;
    let not_found = || ApiError::not_found("Attachment not found");
    let att = model::fetch_by_id(&mut conn, "attachments", &id).await?.ok_or_else(not_found)?;
    let record = model::fetch_by_id(&mut conn, "health_records", &get_s(&att, "record_id")).await?.ok_or_else(not_found)?;
    drop(conn);
    scoped_member(state, user, &get_s(&record, "member_id")).await?;
    Ok(att)
}

async fn plaintext(state: &SharedState, att: &SqliteRow) -> ApiResult<Vec<u8>> {
    let (st, path) = (state.clone(), get_s(att, "file_path"));
    tokio::task::spawn_blocking(move || storage::read_plaintext(&st.cfg.storage_path, &st.cipher, &path))
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?
}

fn bytes_response(data: Vec<u8>, mime: &str, extra: &[(header::HeaderName, String)]) -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_str(mime).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    for (k, v) in extra {
        if let Ok(v) = HeaderValue::from_str(v) {
            headers.insert(k.clone(), v);
        }
    }
    (headers, data).into_response()
}

async fn download(State(state): State<SharedState>, user: User, Path(id): Path<String>) -> ApiResult<Response> {
    let att = attachment_scoped(&state, &user, &id).await?;
    let data = plaintext(&state, &att).await?;
    let name = state.cipher.decrypt_opt(get_opt(&att, "original_name")).unwrap_or_default();
    Ok(bytes_response(data, &get_s(&att, "mime"), &[(header::CONTENT_DISPOSITION, content_disposition(&name))]))
}

async fn preview(State(state): State<SharedState>, user: User, Path(id): Path<String>) -> ApiResult<Response> {
    let att = attachment_scoped(&state, &user, &id).await?;
    let data = plaintext(&state, &att).await?;
    Ok(bytes_response(data, &get_s(&att, "mime"), &[(header::CONTENT_DISPOSITION, "inline".into())]))
}

async fn thumbnail(State(state): State<SharedState>, user: User, Path(id): Path<String>) -> ApiResult<Response> {
    let att = attachment_scoped(&state, &user, &id).await?;
    let (st, hash, path) = (state.clone(), get_s(&att, "content_hash"), get_s(&att, "file_path"));
    let thumb = tokio::task::spawn_blocking(move || {
        storage::get_or_create_thumbnail(&st.cfg.storage_path, &st.cipher, &hash, &path)
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))??;
    Ok(bytes_response(thumb, "image/webp", &[(header::CACHE_CONTROL, "private, max-age=31536000, immutable".into())]))
}

async fn page(
    State(state): State<SharedState>,
    user: User,
    Path((id, page_number)): Path<(String, String)>,
) -> ApiResult<Response> {
    let page_number: i64 = page_number.parse().map_err(|_| {
        ApiError::Validation(vec![crate::error::err_entry(
            "int_parsing",
            &[serde_json::json!("path"), serde_json::json!("page_number")],
            "Input should be a valid integer, unable to parse string as an integer",
            &Value::String(page_number.clone()),
        )])
    })?;
    let att = attachment_scoped(&state, &user, &id).await?;
    if get_s(&att, "mime") != "application/pdf" {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Page rendering is only available for PDFs"));
    }
    let data = plaintext(&state, &att).await?;
    let png = tokio::task::spawn_blocking(move || storage::render_pdf_page(data, page_number))
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))??;
    Ok(bytes_response(png, "image/png", &[(header::CONTENT_DISPOSITION, "inline".into())]))
}

#[cfg(test)]
mod tests {
    #[test]
    fn content_disposition_is_header_safe() {
        assert_eq!(
            super::content_disposition("lab \"report\" é.pdf"),
            "attachment; filename=\"lab report .pdf\"; filename*=UTF-8''lab%20%22report%22%20%C3%A9.pdf"
        );
        assert!(super::content_disposition("ü").starts_with("attachment; filename=\"download\""));
    }
}
