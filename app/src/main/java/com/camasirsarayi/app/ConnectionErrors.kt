package com.camasirsarayi.app

import java.io.IOException
import java.net.SocketTimeoutException

internal fun httpFailureName(status: Int): String = when (status) {
    401 -> "UNAUTHENTICATED"
    403 -> "PERMISSION_DENIED"
    404 -> "NOT_FOUND"
    408, 504 -> "DEADLINE_EXCEEDED"
    429 -> "RESOURCE_EXHAUSTED"
    else -> "UNAVAILABLE"
}

internal class OfflineRequestException : IOException()

internal fun connectionMessage(error: Throwable, code: String?): String? = when {
    error is OfflineRequestException -> "İnternet bağlantını kontrol edip tekrar dene."
    error is SocketTimeoutException || code == "DEADLINE_EXCEEDED" ->
        "Sunucu zamanında yanıt vermedi."
    code == "RESOURCE_EXHAUSTED" -> "İstek sınırına ulaşıldı. Biraz bekleyip tekrar dene."
    code == "UNAUTHENTICATED" -> "Oturumun sona erdi. Yeniden giriş yap."
    code == "PERMISSION_DENIED" -> "Bu işlem için yetkin yok."
    error is IOException || code in setOf("NETWORK", "UNAVAILABLE", "INTERNAL", "UNKNOWN") ->
        "Sunucuya şu anda ulaşılamıyor. Lütfen daha sonra tekrar dene."
    else -> null
}

internal fun shouldCheckBeforeRepeating(error: Throwable, code: String?): Boolean =
    error !is OfflineRequestException &&
        (error is IOException || code in setOf("DEADLINE_EXCEEDED", "UNAVAILABLE", "INTERNAL", "UNKNOWN"))
