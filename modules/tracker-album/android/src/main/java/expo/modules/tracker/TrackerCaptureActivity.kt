package expo.modules.tracker

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.core.content.FileProvider
import androidx.core.os.bundleOf
import androidx.lifecycle.lifecycleScope
import com.canhub.cropper.CropImage
import com.canhub.cropper.CropImageActivity
import com.canhub.cropper.CropImageOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Android restores this activity and its result registrations even when the JS process was killed. */
class TrackerCaptureActivity : ComponentActivity() {
  private val journal by lazy { TrackerCaptureJournal(this) }
  private var external = false
  private var scannerProviderStamp = 0L
  private var retriedProviderUpdate = false
  private var checkingScannerReturn = false
  private val timer = Handler(Looper.getMainLooper())
  private val scannerTimeout = Runnable { end("scan-unavailable") }
  private val permission = registerForActivityResult(RequestPermission()) { allowed ->
    if (allowed) launchCamera() else end("no-permission")
  }
  private val camera = registerForActivityResult(object : TakePicture() {
    override fun createIntent(context: Context, input: Uri): Intent = super.createIntent(context, input).apply {
      clipData = ClipData.newRawUri("Tracker photo", input)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
    }
  }) { ok ->
    if (!ok) end("cancelled")
    else if (journal.raw.length() == 0L) end("error", "The camera returned an empty photo.")
    else openCrop(Uri.fromFile(journal.raw))
  }
  private val gallery = registerForActivityResult(PickVisualMedia()) { uri ->
    if (uri == null) end("cancelled") else openCrop(uri)
  }
  private val crop = registerForActivityResult(StartActivityForResult()) { result ->
    when (result.resultCode) {
      Activity.RESULT_OK -> accept(Uri.fromFile(journal.cropped))
      Activity.RESULT_CANCELED -> end("cancelled")
      else -> end("error", "The crop could not be saved. Please take or choose the photo again.")
    }
  }
  private val scanner = registerForActivityResult(StartIntentSenderForResult()) { result ->
    val uri = result.data?.let { GmsDocumentScanningResult.fromActivityResultIntent(it)?.pages?.singleOrNull()?.imageUri }
    when {
      result.data?.hasExtra(StartIntentSenderForResult.EXTRA_SEND_INTENT_EXCEPTION) == true -> end("scan-unavailable")
      result.resultCode == Activity.RESULT_CANCELED -> handleScannerReturn()
      result.resultCode == Activity.RESULT_OK && uri != null -> accept(uri)
      else -> end("error", "The scanner did not return a reviewed page.")
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (journal.id == null || journal.id != intent.getStringExtra("id") || journal.status !in setOf("waiting", "save-failed")) {
      finish()
      return
    }
    val title = when (journal.source) {
      "scan" -> "Preparing document scanner…"
      "camera" -> "Opening tracker photo…"
      else -> "Opening photo library…"
    }
    setContentView(LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      addView(ProgressBar(this@TrackerCaptureActivity))
      addView(TextView(this@TrackerCaptureActivity).apply { text = title; gravity = Gravity.CENTER })
    })
    onBackPressedDispatcher.addCallback(this) { if (journal.reviewedUri == null) end("cancelled") }
    external = savedInstanceState?.getBoolean("external") ?: false
    scannerProviderStamp = savedInstanceState?.getLong("scannerProviderStamp") ?: 0L
    retriedProviderUpdate = savedInstanceState?.getBoolean("retriedProviderUpdate") ?: false
    checkingScannerReturn = savedInstanceState?.getBoolean("checkingScannerReturn") ?: false
    val reviewed = journal.reviewedUri
    when {
      reviewed != null -> publish(Uri.parse(reviewed))
      checkingScannerReturn -> handleScannerReturn()
      external -> Unit // The restored launcher will receive the camera, crop or scanner result.
      journal.source == "scan" -> prepareScanner()
      journal.source == "library" -> open { gallery.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }
      journal.raw.length() > 0L -> openCrop(Uri.fromFile(journal.raw))
      checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> launchCamera()
      else -> open { permission.launch(Manifest.permission.CAMERA) }
    }
  }

  private fun launchCamera() = open {
    journal.raw.parentFile!!.mkdirs()
    journal.raw.createNewFile()
    val uri = FileProvider.getUriForFile(this, "$packageName.tracker-camera", journal.raw)
    camera.launch(uri)
  }

  private fun openCrop(source: Uri) = open {
    journal.cropped.parentFile!!.mkdirs()
    val options = CropImageOptions().apply {
      outputCompressFormat = Bitmap.CompressFormat.JPEG
      outputCompressQuality = 90
      customOutputUri = Uri.fromFile(journal.cropped)
    }
    val args = bundleOf(CropImage.CROP_IMAGE_EXTRA_SOURCE to source, CropImage.CROP_IMAGE_EXTRA_OPTIONS to options)
    crop.launch(Intent(this, CropImageActivity::class.java).putExtra(CropImage.CROP_IMAGE_EXTRA_BUNDLE, args))
  }

  @Suppress("DEPRECATION")
  private fun providerStamp(): Long = try {
    packageManager.getPackageInfo("com.google.android.gms", 0).lastUpdateTime
  } catch (_: PackageManager.NameNotFoundException) { 0L }

  private fun handleScannerReturn() {
    external = false
    checkingScannerReturn = true
    lifecycleScope.launch {
      // Android can cancel the scanner as Play replaces its own package on first use.
      // Give PackageManager time to commit the replacement before comparing versions.
      if (providerStamp() == scannerProviderStamp) delay(800)
      if (isFinishing) return@launch
      checkingScannerReturn = false
      val current = providerStamp()
      val replaced = scannerProviderStamp > 0L && current > 0L && current != scannerProviderStamp
      when {
        !replaced -> end("cancelled")
        retriedProviderUpdate -> end("scan-unavailable")
        else -> {
          retriedProviderUpdate = true
          prepareScanner()
        }
      }
    }
  }

  private fun prepareScanner() {
    scannerProviderStamp = providerStamp()
    val options = GmsDocumentScannerOptions.Builder()
      .setPageLimit(1).setGalleryImportAllowed(true)
      .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
      .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_BASE).build()
    timer.postDelayed(scannerTimeout, 60_000)
    try {
      GmsDocumentScanning.getClient(options).getStartScanIntent(this)
        .addOnSuccessListener { sender ->
          if (isFinishing || isDestroyed) return@addOnSuccessListener
          timer.removeCallbacks(scannerTimeout)
          lifecycleScope.launchWhenResumed {
            open("scan-unavailable") { scanner.launch(IntentSenderRequest.Builder(sender).build()) }
          }
        }
        .addOnFailureListener { if (!isFinishing && !isDestroyed) end("scan-unavailable") }
        .addOnCanceledListener { if (!isFinishing && !isDestroyed) end("cancelled") }
    } catch (e: Exception) {
      end("scan-unavailable", e.message)
    }
  }

  private fun open(failure: String = "error", launch: () -> Unit) {
    try {
      external = true
      launch()
    } catch (e: Exception) {
      end(failure, e.message)
    }
  }

  private fun accept(uri: Uri) {
    external = false
    journal.recordReviewed(uri)
    publish(uri)
  }

  private fun publish(uri: Uri) {
    val id = checkNotNull(journal.id)
    lifecycleScope.launch {
      try {
        withContext(Dispatchers.IO) { journal.publish(id, uri) }
        end("approved")
      } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
      } catch (e: IllegalArgumentException) {
        end("error", e.message)
      } catch (e: Exception) {
        end("save-failed", e.message ?: "The reviewed page is waiting to be saved.")
      }
    }
  }

  private fun end(status: String, message: String? = null) {
    if (isFinishing || isDestroyed) return
    timer.removeCallbacks(scannerTimeout)
    journal.finish(status, message)
    setResult(Activity.RESULT_OK)
    finish()
  }

  override fun onSaveInstanceState(outState: Bundle) {
    outState.putBoolean("external", external)
    outState.putLong("scannerProviderStamp", scannerProviderStamp)
    outState.putBoolean("retriedProviderUpdate", retriedProviderUpdate)
    outState.putBoolean("checkingScannerReturn", checkingScannerReturn)
    super.onSaveInstanceState(outState)
  }

  override fun onDestroy() {
    timer.removeCallbacks(scannerTimeout)
    super.onDestroy()
  }
}
