// Keeps music playing with the screen off. Android stops a backgrounded app's work unless it runs a
// foreground service, which must show a notification: here, the media notification with the song
// and its buttons, which the lock screen shows too. While a song plays the service also keeps the
// CPU and Wi-Fi awake, and it pauses when headphones are unplugged.
package app.looptone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import java.net.URL

/** What the page last said about the song: MediaBridge.update. */
data class NowPlaying(
    val title: String,
    val artist: String,
    val artworkUrl: String,
    val playing: Boolean,
)

class PlaybackService : Service() {
    companion object {
        private const val CHANNEL = "playback"
        private const val NOTIFICATION = 1
        private const val ACTION = "app.looptone.ACTION"

        /**
         * Show `now` in the notification, starting the service if it isn't running. Call on the
         * main thread. A running service is updated in place: Android refuses to start a
         * foreground service from the background, which is where the next song starts.
         */
        fun show(context: Context, now: NowPlaying) {
            latest = now
            current?.let {
                it.refresh()
                return
            }
            // Only a song started in the app gets here; the service then stays until it stops.
            if (!now.playing) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, PlaybackService::class.java))
            } catch (e: IllegalStateException) {
                // Started from the background after all: no notification this time.
            }
        }

        /** Stop the service and remove the notification. */
        fun stop(context: Context) {
            latest = null
            context.stopService(Intent(context, PlaybackService::class.java))
        }

        @Volatile
        private var latest: NowPlaying? = null

        /** The running service, if any. Touched on the main thread only. */
        private var current: PlaybackService? = null
    }

    private lateinit var session: MediaSessionCompat
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var artwork: Pair<String, Bitmap?>? = null

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (latest?.playing == true) MediaBridge.send("pause")
        }
    }

    override fun onCreate() {
        super.onCreate()
        current = this
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW),
            )
        session = MediaSessionCompat(this, "Looptone").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() = MediaBridge.send("play")
                override fun onPause() = MediaBridge.send("pause")
                override fun onSkipToNext() = MediaBridge.send("next")
                override fun onSkipToPrevious() = MediaBridge.send("previous")
            })
            isActive = true
        }
        ContextCompat.registerReceiver(
            this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra(ACTION)?.let { MediaBridge.send(it) }
        refresh()
        return START_NOT_STICKY
    }

    /** Show what `latest` says. Android requires startForeground soon after every start. */
    private fun refresh() {
        val now = latest
        if (now == null) {
            stopSelf()
            return
        }
        val notification = notification(now)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        else startForeground(NOTIFICATION, notification)
        stayAwake(now.playing)
        loadArtwork(now)
    }

    private fun notification(now: NowPlaying): Notification {
        session.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, now.title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, now.artist)
                .apply {
                    artwork?.takeIf { it.first == now.artworkUrl }?.second?.let {
                        putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it)
                    }
                }
                .build(),
        )
        session.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or
                        PlaybackStateCompat.ACTION_PLAY_PAUSE or
                        PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                        PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS,
                )
                .setState(
                    if (now.playing) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED,
                    PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN,
                    1f,
                )
                .build(),
        )
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(now.title)
            .setContentText(now.artist)
            .setLargeIcon(artwork?.takeIf { it.first == now.artworkUrl }?.second)
            .setContentIntent(open)
            .setOngoing(now.playing)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_previous, "Previous", button(1, "previous"))
            .addAction(
                if (now.playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                if (now.playing) "Pause" else "Play",
                button(2, if (now.playing) "pause" else "play"),
            )
            .addAction(android.R.drawable.ic_media_next, "Next", button(3, "next"))
            .setStyle(
                MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2),
            )
            .build()
    }

    /** A notification button: it starts this service with the action, which hands it to the page. */
    private fun button(code: Int, action: String): PendingIntent =
        PendingIntent.getService(
            this, code,
            Intent(this, PlaybackService::class.java).putExtra(ACTION, action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    /** Fetch the song's picture once, then show the notification again with it. */
    private fun loadArtwork(now: NowPlaying) {
        val url = now.artworkUrl
        // Pictures served by Looptone itself need the page's key; YouTube's are public.
        if (!url.startsWith("https://") || artwork?.first == url) return
        artwork = url to null
        Thread {
            val bitmap = try {
                URL(url).openStream().use { BitmapFactory.decodeStream(it) }
            } catch (e: Exception) {
                null
            }
            if (artwork?.first != url || bitmap == null) return@Thread
            artwork = url to bitmap
            android.os.Handler(mainLooper).post {
                latest?.takeIf { it.artworkUrl == url }?.let {
                    getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(it))
                }
            }
        }.start()
    }

    /** Hold the CPU and Wi-Fi awake while a song plays, and let them sleep while paused. */
    private fun stayAwake(playing: Boolean) {
        if (playing) {
            if (wakeLock == null)
                wakeLock = getSystemService(PowerManager::class.java)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Looptone:playback")
                    .apply { setReferenceCounted(false); acquire() }
            if (wifiLock == null)
                @Suppress("DEPRECATION")
                wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                    .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Looptone:playback")
                    .apply { setReferenceCounted(false); acquire() }
        } else {
            wakeLock?.release()
            wakeLock = null
            wifiLock?.release()
            wifiLock = null
        }
    }

    override fun onDestroy() {
        if (current === this) current = null
        stayAwake(false)
        unregisterReceiver(noisy)
        session.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
