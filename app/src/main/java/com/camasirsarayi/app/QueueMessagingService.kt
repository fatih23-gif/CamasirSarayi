package com.camasirsarayi.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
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
    private var registration = ""
    private var registering = false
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
        val uid = account ?: return
        val dormId = repo.dormId
        if (!BuildConfig.LAUNDRY_WORKER_URL.startsWith("https://") || dormId.isBlank() || !allowed() || registering) return
        val installation = installation()
        val send: (String) -> Unit = send@{ token ->
            if (account != uid || repo.dormId != dormId || installation != prefs.getString("installation", null)) return@send
            val wantsNear = near
            val key = "$uid/$dormId/$installation/$token/$wantsNear"
            if (key == registration) return@send
            registering = true
            repo.call("pushRegister", mapOf("installation" to installation, "token" to token, "near" to wantsNear)) {
                registering = false
                if (it.isSuccess && account == uid && prefs.getString("installation", null) == installation) {
                    registration = key
                    prefs.edit().putString("bound", uid).apply()
                    if (near != wantsNear) sync()
                }
            }
        }
        if (refreshedToken != null) send(refreshedToken)
        else FirebaseMessaging.getInstance().token.addOnSuccessListener { send(it) }
    }

    fun signOut() {
        val id = prefs.getString("installation", null)
        prefs.edit().remove("bound").remove("installation").apply()
        registration = ""
        context.getSystemService(NotificationManager::class.java).cancelAll()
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

    fun firstDelivery(id: String): Boolean {
        val recent = prefs.getString("recent_deliveries", "").orEmpty().split(',').filter { it.isNotEmpty() }
        if (id in recent) return false
        prefs.edit().putString("recent_deliveries", (recent + id).takeLast(100).joinToString(",")).apply()
        return true
    }

    companion object {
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
        if (kind !in setOf("queue", "claim", "near", "unloaded")) return
        val push = QueuePush(this, LaundryRepository(this))
        if (!push.accepts(payload) || !push.allowed() || !push.firstDelivery(id)) return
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
        try {
            getSystemService(NotificationManager::class.java).notify(id, 1, notification)
        } catch (_: SecurityException) {
            // Permission can change between the check and posting.
        }
    }
}
