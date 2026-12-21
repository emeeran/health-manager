package com.healthmanager.v2

import android.content.Intent
import android.os.Bundle
import android.print.PrintManager
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import java.io.File

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // The Android WebView ignores window.print() and blob downloads, so the
    // SPA calls these instead (frontend/src/lib/desktop.ts). The webview
    // only ever loads the in-process loopback backend.
    webView.addJavascriptInterface(AndroidBridge(this, webView), "HmAndroid")
  }
}

class AndroidBridge(
  private val activity: MainActivity,
  private val webView: WebView,
) {
  /** The system print dialog for the current page ("Save as PDF" included). */
  @JavascriptInterface
  fun print(title: String) {
    activity.runOnUiThread {
      val name = title.ifBlank { "Family Health Manager" }
      val printManager = activity.getSystemService(PrintManager::class.java)
      printManager.print(name, webView.createPrintDocumentAdapter(name), null)
    }
  }

  /** Hands an exported file to the share sheet (Files, Drive, mail, chat…). */
  @JavascriptInterface
  fun shareFile(filename: String, mime: String, base64: String) {
    val safeName = filename.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "export" }
    val dir = File(activity.cacheDir, "exports").apply { mkdirs() }
    // One export at a time: older ones are not needed once shared.
    dir.listFiles()?.forEach { it.delete() }
    val file = File(dir, safeName)
    file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
    val uri = FileProvider.getUriForFile(
      activity, "${activity.packageName}.fileprovider", file,
    )
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mime.ifBlank { "application/octet-stream" }
      putExtra(Intent.EXTRA_STREAM, uri)
      putExtra(Intent.EXTRA_TITLE, safeName)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.runOnUiThread {
      activity.startActivity(Intent.createChooser(send, safeName))
    }
  }
}
