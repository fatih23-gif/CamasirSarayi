package com.camasirsarayi.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.UUID

internal class QueuePush(private val context: Context, private val repo: LaundryRepository) {
    private val prefs = context.getSharedPreferences("queue_push", Context.MODE_PRIVATE)
    private val account get() = repo.auth?.currentUser?.uid
    var near: Boolean
        get() = account?.let { prefs.getBoolean("near_" + it, false) } ?: false
        set(value) {
            account?.let { prefs.edit().putBoolean("near_" + it, value).apply() }
            sync()
        }

    private fun installation(): String = prefs.getString("installation", null) ?: UUID.randomUUID().toString().also {
        prefs.edit().putString("installation", it).apply()
    }

    fun allowed(): Boolean {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        return Build.VERSION.SDK_INT < 26 ||
            context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL)?.importance !=
            NotificationManager.IMPORTANCE_NONE
    }

    fun settingsIntent() = if (Build.VERSION.SDK_INT >= 26) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    } else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + context.packageName))

    fun sync(refreshedToken: String? = null) {
        // Activity and messaging-service calls share one main-thread registration.
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post { sync(refreshedToken) }
            return
        }
        val uid = account ?: return
        val dormId = repo.dormId
        if (!BuildConfig.LAUNDRY_WORKER_URL.startsWith("https://") || dormId.isBlank() || !allowed()) return
        val installation = installation()
        val matchesSession = {
            account == uid && repo.dormId == dormId && installation == prefs.getString("installation", null)
        }
        val scope = "$uid/$dormId/$installation/$near"
        if (inFlightScope != null) {
            if (refreshedToken != null || inFlightScope != scope && pendingScope != scope) {
                pendingScope = scope
                pendingSync = { if (matchesSession()) sync(refreshedToken) }
            }
            return
        }
        inFlightScope = scope
        val finish = {
            inFlightScope = null
            val next = pendingSync
            pendingSync = null
            pendingScope = null
            next?.invoke()
            Unit
        }
        val send: (String) -> Unit = send@{ token ->
            if (!matchesSession() || !allowed()) {
                finish()
                return@send
            }
            val wantsNear = near
            val key = "$uid/$dormId/$installation/$token/$wantsNear"
            if (key == registration) {
                finish()
                return@send
            }
            repo.call("pushRegister", mapOf("installation" to installation, "token" to token, "near" to wantsNear)) {
                if (it.isSuccess && matchesSession()) {
                    registration = key
                    prefs.edit().putString("bound", uid).apply()
                }
                finish()
            }
        }
        if (refreshedToken != null) send(refreshedToken)
        else FirebaseMessaging.getInstance().token
            .addOnSuccessListener { send(it) }
            .addOnFailureListener { finish() }
            .addOnCanceledListener { finish() }
    }

    fun signOut() {
        val id = prefs.getString("installation", null)
        synchronized(notificationLock) {
            prefs.edit().remove("bound").remove("installation").apply()
            context.getSystemService(NotificationManager::class.java).cancelAll()
        }
        registration = ""
        pendingScope = null
        pendingSync = null
        if (id != null && repo.dormId.isNotBlank() && BuildConfig.LAUNDRY_WORKER_URL.isNotBlank()) {
            repo.call("pushUnregister", mapOf("installation" to id)) {}
        }
    }

    fun accepts(data: Map<String, String>): Boolean {
        val uid = account ?: return false
        return uid == data["uid"] && uid == prefs.getString("bound", null) &&
            repo.dormId == data["dormId"] && prefs.getString("installation", null) == data["installation"] &&
            (data["expires"]?.toLongOrNull() ?: 0L) > System.currentTimeMillis()
    }

    fun postOnce(id: String, post: () -> Boolean): Boolean = synchronized(notificationLock) {
        val recent = prefs.getString("recent_deliveries", "").orEmpty().split(',').filter { it.isNotEmpty() }
        if (id in recent) return@synchronized false
        try {
            if (!post()) return@synchronized false
        } catch (_: SecurityException) {
            return@synchronized false
        }
        prefs.edit().putString("recent_deliveries", (recent + id).takeLast(100).joinToString(",")).apply()
        true
    }

    companion object {
        private val mainHandler = Handler(Looper.getMainLooper())
        private val notificationLock = Any()
        private var registration = ""
        private var inFlightScope: String? = null
        private var pendingScope: String? = null
        private var pendingSync: (() -> Unit)? = null
        const val CHANNEL = "laundry_queue"
        fun createChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= 26) {
                context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                    NotificationChannel(CHANNEL, "Çamaşır sırası ve makine", NotificationManager.IMPORTANCE_HIGH)
                )
            }
        }
    }
}

class QueueMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        QueuePush(this, LaundryRepository(this)).sync(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val payload = message.data
        val id = payload["id"] ?: return
        val kind = payload["kind"] ?: return
        if (kind !in setOf("queue", "claim", "near", "unloaded", "unload-reminder", "anomaly-alert")) return
        val push = QueuePush(this, LaundryRepository(this))
        if (!push.accepts(payload) || !push.allowed()) return
        QueuePush.createChannel(this)
        val open = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            action = "com.camasirsarayi.app.QUEUE_NOTIFICATION"
            payload.forEach { (key, value) -> putExtra(key, value) }
        }
        val pending = PendingIntent.getActivity(this, id.hashCode(), open,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(this, QueuePush.CHANNEL)
            .setSmallIcon(R.drawable.ic_bell)
            .setContentTitle(payload["title"])
            .setContentText(payload["body"])
            .setContentIntent(pending)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setTimeoutAfter((payload["expires"]?.toLongOrNull()?.minus(System.currentTimeMillis()) ?: 1L).coerceAtLeast(1L))
            .setAutoCancel(true)
            .build()
        push.postOnce(id) {
            if (!push.accepts(payload) || !push.allowed()) return@postOnce false
            getSystemService(NotificationManager::class.java).notify(id, 1, notification)
            true
        }
    }
}
