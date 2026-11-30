package expo.modules.tracker

import android.app.Activity
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult
import androidx.lifecycle.Lifecycle
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

class TrackerDocumentScannerModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var pending: Promise? = null
  private var launcher: ActivityResultLauncher<IntentSenderRequest>? = null
  private val timeout = Runnable { pending?.let { finish(it, error = "Scanner setup timed out.") } }

  override fun definition() = ModuleDefinition {
    Name("TrackerDocumentScanner")

    AsyncFunction("scanAsync") { promise: Promise ->
      val host = appContext.currentActivity as? ComponentActivity
      when {
        host == null -> promise.reject("ERR_SCAN_UNAVAILABLE", "No active Android screen.", null)
        pending != null -> promise.reject("ERR_SCAN_BUSY", "A scan is already open.", null)
        else -> start(host, promise)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityDestroys { pending?.let { finish(it) } }
    OnDestroy { main.post { pending?.let { finish(it) } } }
  }

  private fun start(host: ComponentActivity, promise: Promise) {
    pending = promise
    try {
      launcher = host.activityResultRegistry.register("tracker-scan-" + UUID.randomUUID(), StartIntentSenderForResult()) { result ->
        try {
          when {
            result.data?.hasExtra(StartIntentSenderForResult.EXTRA_SEND_INTENT_EXCEPTION) == true ->
              finish(promise, error = "Android could not open the scanner.")
            result.resultCode == Activity.RESULT_CANCELED -> finish(promise)
            result.resultCode != Activity.RESULT_OK -> finish(promise, error = "The scanner did not return a page.")
            else -> {
              val uri = GmsDocumentScanningResult.fromActivityResultIntent(result.data)?.pages?.singleOrNull()?.imageUri
              if (uri == null) finish(promise, error = "The scanner returned an empty page.")
              else finish(promise, uri.toString())
            }
          }
        } catch (e: Exception) {
          finish(promise, error = e.message ?: "Cannot read the scanned page.")
        }
      }

      val options = GmsDocumentScannerOptions.Builder()
        .setPageLimit(1)
        .setGalleryImportAllowed(true)
        .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
        .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_BASE)
        .build()
      // This bounds first-use module setup only. Reviewing a page has no time limit.
      main.postDelayed(timeout, 60_000)
      GmsDocumentScanning.getClient(options).getStartScanIntent(host)
        .addOnSuccessListener { sender ->
          if (pending !== promise) return@addOnSuccessListener
          main.removeCallbacks(timeout)
          if (!host.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            finish(promise)
          } else {
            try {
              launcher?.launch(IntentSenderRequest.Builder(sender).build())
            } catch (e: Exception) {
              finish(promise, error = e.message ?: "Android could not start the scanner.")
            }
          }
        }
        .addOnFailureListener { finish(promise, error = it.message ?: "Google document scanner is unavailable.") }
        .addOnCanceledListener { finish(promise) }
    } catch (e: Exception) {
      finish(promise, error = e.message ?: "Google document scanner is unavailable.")
    }
  }

  private fun finish(request: Promise, uri: String? = null, error: String? = null) {
    if (pending !== request) return
    pending = null
    main.removeCallbacks(timeout)
    launcher?.unregister()
    launcher = null
    if (error == null) request.resolve(uri) else request.reject("ERR_SCAN_UNAVAILABLE", error, null)
  }
}
