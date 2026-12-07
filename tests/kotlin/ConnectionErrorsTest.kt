package com.camasirsarayi.app

import java.net.SocketTimeoutException

fun main() {
    val codes = mapOf(401 to "UNAUTHENTICATED", 403 to "PERMISSION_DENIED", 404 to "NOT_FOUND",
        408 to "DEADLINE_EXCEEDED", 429 to "RESOURCE_EXHAUSTED", 503 to "UNAVAILABLE", 504 to "DEADLINE_EXCEEDED")
    codes.forEach { (status, code) -> check(httpFailureName(status) == code) }
    val offline = OfflineRequestException()
    check(connectionMessage(offline, null)?.startsWith("İnternet") == true)
    check(!shouldCheckBeforeRepeating(offline, null))
    val timeout = SocketTimeoutException()
    check(connectionMessage(timeout, null)?.contains("zamanında") == true)
    check(shouldCheckBeforeRepeating(timeout, null))
    check(shouldCheckBeforeRepeating(IllegalStateException(), "INTERNAL"))
    check(connectionMessage(IllegalStateException(), "RESOURCE_EXHAUSTED")?.contains("sınırına") == true)
    println("PASS: HTTP sınıfları, bağlantı, zaman aşımı, belirsiz sonuç ve istek sınırı")
}
