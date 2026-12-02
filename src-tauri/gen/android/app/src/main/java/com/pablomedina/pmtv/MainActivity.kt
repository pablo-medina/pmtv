package com.pablomedina.pmtv

import android.app.UiModeManager
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var immersive = false

  override fun onCreate(savedInstanceState: Bundle?) {
    // The interface is always dark, so the system bars always use light icons.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    // Edge-to-edge draws behind the system bars; keep the interface clear of them except in
    // full-screen video, where the bars are hidden.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      if (immersive) view.setPadding(0, 0, 0, 0)
      else view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    webView.addJavascriptInterface(PmtvAndroid(this), "PmtvAndroid")
  }

  /** Methods available to the interface as `window.PmtvAndroid` (see src/bridge.ts). */
  class PmtvAndroid(private val activity: MainActivity) {
    @JavascriptInterface
    fun isTelevision(): Boolean {
      val uiMode = activity.getSystemService(UiModeManager::class.java)
      return uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
        activity.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    }

    /** Prevents the screen from sleeping while video plays. */
    @JavascriptInterface
    fun setKeepScreenOn(on: Boolean) {
      activity.runOnUiThread {
        if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }

    /** Hides the system bars for full-screen video; phones rotate to landscape. */
    @JavascriptInterface
    fun setImmersive(on: Boolean) {
      activity.runOnUiThread { activity.applyImmersive(on, isTelevision()) }
    }
  }

  private fun applyImmersive(on: Boolean, television: Boolean) {
    immersive = on
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (on) {
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
    if (!television) {
      requestedOrientation =
        if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
    ViewCompat.requestApplyInsets(findViewById(android.R.id.content))
  }
}
