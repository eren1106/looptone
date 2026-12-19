// Times karaoke's vocal model (UVR-MDX-NET-Inst_HQ_4, the one desktop karaoke runs) on this phone,
// piece after piece, with ONNX Runtime run from Android code. Karaoke needs each piece done in
// under 4.44 s (the audio one piece moves forward) to keep up with the music.
//
// Put model.onnx and input.bin (prepare.ts) in the app's files folder, then start it with adb:
//   am start -S -n app.looptone.spike.karaoke/.MainActivity --es ep cpu --ei threads 4 --ei pieces 10
// ep: cpu, xnnpack, nnapi, webgpu or qnn. --es flags, comma-separated: for nnapi fp16, nchw and
// cpu_disabled; for webgpu and qnn their settings as key=value (preferredLayout=NHWC,
// backend_type=gpu).
// --es log info adds ONNX Runtime's own messages to logcat.
// Lines go to the screen and to logcat (tag KaraokeSpeed); the first piece's output is saved as
// out-<label>.bin for check.py to compare with the desktop's.
package app.looptone.spike.karaoke

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtLoggingLevel
import ai.onnxruntime.OrtSession
import ai.onnxruntime.providers.NNAPIFlags
import android.app.Activity
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import android.view.WindowManager
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.EnumSet

private const val TAG = "KaraokeSpeed"

class MainActivity : Activity() {
    private lateinit var text: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        text = TextView(this).apply {
            textSize = 13f
            setPadding(32, 32, 32, 32)
        }
        setContentView(ScrollView(this).apply { addView(text) })
        val ep = intent.getStringExtra("ep") ?: "cpu"
        val threads = intent.getIntExtra("threads", 4)
        val pieces = intent.getIntExtra("pieces", 10)
        val flags = intent.getStringExtra("flags") ?: ""
        val log = intent.getStringExtra("log") ?: "warning"
        Thread({ measure(ep, threads, pieces, flags, log) }, "measure").start()
    }

    private fun say(line: String) {
        Log.i(TAG, line)
        runOnUiThread { text.append(line + "\n") }
    }

    /** Battery temperature and Android's own throttling level (0 = none). */
    private fun heat(): String {
        val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val celsius = (battery?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
        val throttle =
            if (Build.VERSION.SDK_INT >= 29) getSystemService(PowerManager::class.java).currentThermalStatus
            else -1
        return "battery ${celsius}C, throttle $throttle"
    }

    private fun nnapiFlags(flags: String): EnumSet<NNAPIFlags> {
        val set = EnumSet.noneOf(NNAPIFlags::class.java)
        for (flag in flags.split(',').map { it.trim() }.filter { it.isNotEmpty() })
            set += when (flag) {
                "fp16" -> NNAPIFlags.USE_FP16
                "nchw" -> NNAPIFlags.USE_NCHW
                "cpu_disabled" -> NNAPIFlags.CPU_DISABLED
                else -> error("unknown NNAPI flag $flag")
            }
        return set
    }

    private fun settings(flags: String): Map<String, String> =
        flags.split(',').map { it.trim() }.filter { it.isNotEmpty() }.associate {
            val (key, value) = it.split('=', limit = 2)
            key to value
        }

    private fun measure(ep: String, threads: Int, pieces: Int, flags: String, log: String) {
        val label = listOf(ep, "$threads", flags.replace(',', '+')).filter { it.isNotEmpty() }.joinToString("-")
        try {
            val model = File(filesDir, "model.onnx").readBytes()
            val raw = File(filesDir, "input.bin").readBytes()
            val input: FloatBuffer =
                ByteBuffer.allocateDirect(raw.size).order(ByteOrder.LITTLE_ENDIAN).put(raw).rewind().let {
                    (it as ByteBuffer).asFloatBuffer()
                }
            val env = OrtEnvironment.getEnvironment(
                if (log == "info") OrtLoggingLevel.ORT_LOGGING_LEVEL_INFO else OrtLoggingLevel.ORT_LOGGING_LEVEL_WARNING,
            )
            val options = OrtSession.SessionOptions().apply {
                setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
                // The model takes any batch size. Fixing it at 1 lets ONNX Runtime work out every
                // shape in advance, which NNAPI needs.
                setSymbolicDimensionValue("batch_size", 1)
                when (ep) {
                    "cpu" -> setIntraOpNumThreads(threads)
                    // XNNPACK brings its own threads; ONNX Runtime's should then stay out of the way.
                    "xnnpack" -> {
                        setIntraOpNumThreads(1)
                        addConfigEntry("session.intra_op.allow_spinning", "0")
                        addXnnpack(mapOf("intra_op_num_threads" to "$threads"))
                    }
                    "nnapi" -> {
                        setIntraOpNumThreads(threads)
                        addNnapi(nnapiFlags(flags))
                    }
                    // The graphics chip through Vulkan, as desktop karaoke runs (there through the
                    // browser's WebGPU). Needs the plain build: see app/build.gradle.kts.
                    "webgpu" -> {
                        setIntraOpNumThreads(threads)
                        addWebGPU(settings(flags))
                    }
                    // Qualcomm's own engine. backend_type=gpu runs on the graphics chip.
                    "qnn" -> {
                        setIntraOpNumThreads(threads)
                        addQnn(settings(flags))
                    }
                    else -> error("unknown ep $ep")
                }
            }
            say("START $label: ${pieces} pieces, ${heat()}")
            val loadStart = System.nanoTime()
            val session = env.createSession(model, options)
            say("session ready in ${(System.nanoTime() - loadStart) / 1_000_000} ms")
            val shape = longArrayOf(1, 4, 2560, 256)
            val times = mutableListOf<Long>()
            for (piece in 1..pieces) {
                input.rewind()
                val start = System.nanoTime()
                OnnxTensor.createTensor(env, input, shape).use { tensor ->
                    session.run(mapOf("input" to tensor)).use { result ->
                        val out = (result.get(0) as OnnxTensor).floatBuffer
                        val ms = (System.nanoTime() - start) / 1_000_000
                        times += ms
                        say("piece $piece: $ms ms, ${heat()}")
                        if (piece == 1) save(out, File(filesDir, "out-$label.bin"))
                    }
                }
            }
            val rest = times.drop(1).sorted()
            val median = if (rest.isEmpty()) times[0] else rest[rest.size / 2]
            val summary = "RESULT $label first=${times[0]} median=$median max=${times.max()} " +
                "last=${times.last()} total=${times.sum()} ms, ${heat()}"
            say(summary)
            File(filesDir, "result-$label.txt").writeText(times.joinToString("\n") + "\n" + summary + "\n")
            session.close()
        } catch (e: Throwable) {
            say("FAILED $label: $e")
            Log.e(TAG, "failed", e)
        }
    }

    private fun save(out: FloatBuffer, file: File) {
        val bytes = ByteBuffer.allocate(out.remaining() * 4).order(ByteOrder.LITTLE_ENDIAN)
        bytes.asFloatBuffer().put(out)
        file.writeBytes(bytes.array())
    }
}
