package app

// Record attachments: scans, reports, prescriptions. The bytes go to groot
// storage (local disk by default) under records/<record id>/; the rows
// keep the name, type, size and a SHA-256 for integrity.
//
//	POST   /records/{recordId}/attachments   multipart "files" (one or more) → 201 [attachment]
//	GET    /attachments/{id}                 the file (?inline=1 to view in the browser)
//	DELETE /attachments/{id}                 204

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/emeeran/health-manager/groot/core/api"
	"github.com/emeeran/health-manager/groot/core/storage"
)

// MaxAttachmentBytes is the largest file accepted.
const MaxAttachmentBytes = 50 << 20

// AttachmentsPath is the upload route prefix, for the server's LargeBodyPaths.
const AttachmentsPath = "/api/v1/records/*"

// Attachment is a file on a record, as the API sends it.
type Attachment struct {
	ID           int64    `json:"id"`
	RecordID     int64    `json:"recordId"`
	OriginalName string   `json:"originalName"`
	Mime         string   `json:"mime"`
	Size         int64    `json:"size"`
	ContentHash  string   `json:"contentHash"`
	CreatedAt    api.Time `json:"createdAt"`
}

const attachmentColumns = `id, record_id, original_name, mime, size, content_hash, created_at`

// scanAttachment reads attachmentColumns, then any extra columns into extra.
func scanAttachment(row interface{ Scan(...any) error }, extra ...any) (Attachment, error) {
	var a Attachment
	var created int64
	err := row.Scan(append([]any{&a.ID, &a.RecordID, &a.OriginalName, &a.Mime, &a.Size, &a.ContentHash, &created}, extra...)...)
	a.CreatedAt = api.MillisTime(created)
	return a, err
}

func (h *Health) attachments(ctx context.Context, recordID int64) ([]Attachment, error) {
	rows, err := h.DB.QueryContext(ctx, `SELECT `+attachmentColumns+` FROM attachments WHERE record_id = ? ORDER BY id`, recordID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Attachment{}
	for rows.Next() {
		a, err := scanAttachment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (h *Health) registerAttachments(rt *api.Router) {
	rt.Post("/records/{recordId}/attachments", h.upload)
	rt.Get("/attachments/{id}", h.download)
	rt.Delete("/attachments/{id}", h.deleteAttachment)
}

// safeName keeps a file name usable as a storage key segment.
func safeName(name string) string {
	name = path.Base(strings.ReplaceAll(name, "\\", "/"))
	var b strings.Builder
	for _, c := range name {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '.', c == '-', c == '_':
			b.WriteRune(c)
		default:
			b.WriteByte('_')
		}
	}
	s := strings.Trim(b.String(), ".")
	if s == "" {
		s = "file"
	}
	if len(s) > 80 {
		s = s[len(s)-80:]
	}
	return s
}

func (h *Health) upload(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	rid, err := pathID(r, "recordId")
	if err != nil {
		return err
	}
	var exists int
	if err := h.DB.QueryRowContext(ctx, `SELECT 1 FROM records WHERE id = ?`, rid).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return api.NotFound("Record not found")
		}
		return err
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4*MaxAttachmentBytes)
	mr, err := r.MultipartReader()
	if err != nil {
		return api.BadRequest("Expected multipart/form-data with files")
	}
	var saved []Attachment
	var stored []string
	fail := func(err error) error {
		if len(stored) > 0 {
			_ = h.Files.Delete(context.WithoutCancel(ctx), stored)
		}
		for _, a := range saved {
			_, _ = h.DB.ExecContext(context.WithoutCancel(ctx), `DELETE FROM attachments WHERE id = ?`, a.ID)
		}
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return api.NewError(http.StatusRequestEntityTooLarge, api.CodePayloadTooLarge, "Upload is too large")
		}
		return err
	}
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return fail(api.BadRequest("Could not read the upload"))
		}
		if part.FileName() == "" {
			part.Close()
			continue
		}
		a, key, err := h.saveFile(ctx, rid, part)
		part.Close()
		if key != "" {
			stored = append(stored, key)
		}
		if err != nil {
			return fail(err)
		}
		saved = append(saved, a)
	}
	if len(saved) == 0 {
		return api.Invalid("files", "Choose at least one file")
	}
	return api.Created(w, saved)
}

// saveFile spools one part to a temp file (hashing and size-checking it),
// then stores it and records the row.
func (h *Health) saveFile(ctx context.Context, recordID int64, part *multipart.Part) (Attachment, string, error) {
	tmp, err := os.CreateTemp("", "attachment-*")
	if err != nil {
		return Attachment{}, "", err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, hash), io.LimitReader(part, MaxAttachmentBytes+1))
	if err != nil {
		return Attachment{}, "", err
	}
	if n > MaxAttachmentBytes {
		return Attachment{}, "", api.Invalid("files", part.FileName()+" is larger than 50 MB")
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return Attachment{}, "", err
	}
	name := part.FileName()
	ctype := ""
	if v := part.Header["Content-Type"]; len(v) > 0 {
		ctype = v[0]
	}
	if ctype == "" || ctype == "application/octet-stream" {
		if t := mime.TypeByExtension(path.Ext(name)); t != "" {
			ctype = t
		} else {
			ctype = storage.ContentTypeOf(name)
		}
	}
	key := "records/" + strconv.FormatInt(recordID, 10) + "/" + uuid.NewString()[:8] + "-" + safeName(name)
	if _, err := h.Files.Put(ctx, key, tmp, ctype); err != nil {
		return Attachment{}, "", err
	}
	a, err := scanAttachment(h.DB.QueryRowContext(ctx, `INSERT INTO attachments (record_id, storage_key, original_name, mime, size, content_hash, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING `+attachmentColumns,
		recordID, key, name, ctype, n, hex.EncodeToString(hash.Sum(nil)), h.Now().UnixMilli()))
	return a, key, err
}

func (h *Health) attachmentKey(ctx context.Context, r *http.Request) (Attachment, string, error) {
	id, err := pathID(r, "id")
	if err != nil {
		return Attachment{}, "", err
	}
	var key string
	a, err := scanAttachment(h.DB.QueryRowContext(ctx, `SELECT `+attachmentColumns+`, storage_key FROM attachments WHERE id = ?`, id), &key)
	if errors.Is(err, sql.ErrNoRows) {
		return a, "", api.NotFound("Attachment not found")
	}
	return a, key, err
}

func (h *Health) download(w http.ResponseWriter, r *http.Request) error {
	a, key, err := h.attachmentKey(r.Context(), r)
	if err != nil {
		return err
	}
	body, _, err := h.Files.Open(r.Context(), key)
	if err != nil {
		return api.NotFound("Attachment file is missing")
	}
	defer body.Close()
	disposition := "attachment"
	// Inline only for types a browser shows without running them.
	if r.URL.Query().Get("inline") == "1" && !storage.IsActiveContentType(a.Mime) {
		disposition = "inline"
	}
	w.Header().Set("Content-Type", a.Mime)
	w.Header().Set("Content-Length", strconv.FormatInt(a.Size, 10))
	w.Header().Set("Content-Disposition", disposition+"; "+storage.DispositionFileName(a.OriginalName))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	_, err = io.Copy(w, body)
	return err
}

func (h *Health) deleteAttachment(w http.ResponseWriter, r *http.Request) error {
	a, key, err := h.attachmentKey(r.Context(), r)
	if err != nil {
		return err
	}
	if _, err := h.DB.ExecContext(r.Context(), `DELETE FROM attachments WHERE id = ?`, a.ID); err != nil {
		return err
	}
	h.deleteFiles(r.Context(), []string{key})
	return api.NoContent(w)
}

// memberFilesCleanup and recordFilesCleanup are the members' and records'
// beforeDelete: they collect the files of the row about to go and return a
// func deleting them once it has (the attachment rows go by ON DELETE CASCADE).
func (h *Health) memberFilesCleanup(ctx context.Context, memberID int64) (func(), error) {
	return h.fileCleanup(ctx, `SELECT a.storage_key FROM attachments a JOIN records r ON r.id = a.record_id WHERE r.member_id = ?`, memberID)
}

func (h *Health) recordFilesCleanup(ctx context.Context, recordID int64) (func(), error) {
	return h.fileCleanup(ctx, `SELECT storage_key FROM attachments WHERE record_id = ?`, recordID)
}

// fileCleanup collects the storage keys query finds for id and returns a
// func deleting them, to run once the rows are gone.
func (h *Health) fileCleanup(ctx context.Context, query string, id int64) (func(), error) {
	rows, err := h.DB.QueryContext(ctx, query, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return func() {
		if len(keys) > 0 {
			h.deleteFiles(ctx, keys)
		}
	}, nil
}

// deleteFiles removes stored files whose rows are already gone. The delete
// has succeeded by then, so a storage failure is logged with the keys (to
// remove by hand, e.g. from the Storage page) rather than failing it.
func (h *Health) deleteFiles(ctx context.Context, keys []string) {
	if err := h.Files.Delete(context.WithoutCancel(ctx), keys); err != nil {
		slog.ErrorContext(ctx, "attachment files left in storage", "keys", keys, "error", err)
	}
}
