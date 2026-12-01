package expo.modules.tracker

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.util.UUID

class TrackerCameraProvider : FileProvider()

/** One capture owns one workout, one private JPEG and one album filename across restarts. */
internal class TrackerCaptureJournal(private val context: Context) {
  private companion object { val publishLock = Any() }
  private val prefs = context.getSharedPreferences("tracker.capture", Context.MODE_PRIVATE)
  val id: String? get() = prefs.getString("id", null)
  val status: String get() = prefs.getString("status", "waiting")!!
  val reviewedUri: String? get() = prefs.getString("reviewedUri", null)
  val request: String get() = checkNotNull(prefs.getString("request", null))
  val source: String get() = JSONObject(request).getString("source")
  val raw: File get() = File(context.filesDir, "tracker-camera/${checkNotNull(id)}.jpg")
  val cropped: File get() = File(context.filesDir, "tracker-review/${checkNotNull(id)}.jpg")
  private fun photo(id: String) = File(context.filesDir, "tracker-pages/$id.jpg")

  fun begin(json: String) {
    check(id == null) { "Finish saving the open tracker page first." }
    val data = JSONObject(json)
    val photoId = data.getString("photoId")
    require(UUID.fromString(photoId).toString() == photoId)
    require(data.getString("source") in setOf("scan", "camera", "library"))
    check(prefs.edit().putString("id", photoId).putString("request", json)
      .putString("status", "waiting").commit()) { "Could not save the capture request." }
  }

  fun recordReviewed(uri: Uri) {
    check(prefs.edit().putString("reviewedUri", uri.toString()).commit())
  }

  fun finish(status: String, message: String? = null) {
    check(prefs.edit().putString("status", status).putString("message", message).commit())
  }

  fun pending(): String? {
    val photoId = id ?: return null
    // Rename is the commit point if Android stopped us before the status write.
    val state = if (photo(photoId).isFile) "approved" else status
    return JSONObject().put("request", JSONObject(request)).put("status", state)
      .put("message", prefs.getString("message", null)).toString()
  }

  fun publish(photoId: String, uri: Uri) = synchronized(publishLock) {
    val target = photo(photoId)
    if (target.isFile) return@synchronized
    target.parentFile!!.mkdirs()
    val tmp = File(target.parentFile, "$photoId.part")
    checkNotNull(context.contentResolver.openInputStream(uri)).use { input ->
      tmp.outputStream().use { out ->
        require(input.read() == 255 && input.read() == 216 && input.read() == 255) { "The reviewed image is not a JPEG." }
        out.write(byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte()))
        require(input.copyTo(out) > 0) { "The reviewed page is empty." }
        out.fd.sync()
      }
    }
    check(tmp.renameTo(target)) { "Could not store the reviewed tracker page." }
  }

  fun clear(photoId: String) {
    if (id != photoId) return
    raw.delete()
    cropped.delete()
    File(photo(photoId).parentFile, "$photoId.part").delete()
    check(prefs.edit().clear().commit())
  }
}
