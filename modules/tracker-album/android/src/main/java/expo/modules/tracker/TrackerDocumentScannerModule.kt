package expo.modules.tracker

import android.content.Intent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TrackerDocumentScannerModule : Module() {
  private val journal get() = TrackerCaptureJournal(requireNotNull(appContext.reactContext))
  private var waiting: Promise? = null
  private val captureCode = 0x4b37

  override fun definition() = ModuleDefinition {
    Name("TrackerDocumentScanner")

    AsyncFunction("getPendingAsync") { journal.pending() }
    AsyncFunction("clearAsync") { id: String -> journal.clear(id) }.runOnQueue(Queues.MAIN)
    AsyncFunction("captureAsync") { json: String, promise: Promise ->
      journal.begin(json)
      open(promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("resumeAsync") { id: String, promise: Promise ->
      check(journal.id == id)
      open(promise)
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, (requestCode) ->
      if (requestCode == captureCode) {
        waiting?.resolve(null)
        waiting = null
      }
    }
    OnDestroy { waiting = null }
  }

  private fun open(promise: Promise) {
    check(waiting == null) { "A tracker capture is already open." }
    try {
      val host = requireNotNull(appContext.currentActivity) { "Reopen the workout tracker to continue." }
      waiting = promise
      host.startActivityForResult(Intent(host, TrackerCaptureActivity::class.java).putExtra("id", journal.id), captureCode)
    } catch (e: Exception) {
      waiting = null
      journal.finish("error", e.message)
      promise.resolve(null)
    }
  }
}
