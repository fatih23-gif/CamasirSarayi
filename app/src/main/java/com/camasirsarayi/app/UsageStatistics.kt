package com.camasirsarayi.app

import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import org.json.JSONArray
import org.json.JSONObject

internal fun MainActivity.usageStatistics() {
    if (!admin || operationsStaff || member.optString("status") != "ACTIVE") {
        notice("Kullanım istatistikleri yurt yönetimine ayrılmıştır.", pink)
        return
    }
    val account = repo.auth?.currentUser?.uid
    val dorm = repo.dormId
    val week = model.usageWeek
    val key = "$account/$dorm/$week"
    fun load() {
        val requestId = ++model.usageRequestId
        model.usageKey = key
        model.usageResult.value = null
        // The ViewModel receives the result even when the Activity is recreated.
        repo.call("usageStats", mapOf("week" to week)) { result ->
            if (model.usageRequestId == requestId && model.usageKey == key &&
                repo.auth?.currentUser?.uid == account && repo.dormId == dorm) {
                model.usageResult.value = result
            }
        }
    }
    button(if (week == 0) "Bu hafta" else "Önceki hafta", lightSlate, navyTitle) {
        choose("Hafta seç", listOf("Bu hafta", "Önceki hafta")) { selected ->
            if (model.usageWeek != selected) {
                model.usageWeek = selected
                model.usagePage = 0
                render()
            }
        }
    }
    if (model.usageKey != key) {
        ui.content.post {
            if (!isDestroyed && model.page == "usageStats" && model.usageWeek == week &&
                repo.dormId == dorm && model.usageKey != key) load()
        }
        return notice("Kullanım verileri yükleniyor…")
    }
    val result = model.usageResult.value ?: return notice("Kullanım verileri yükleniyor…")
    val data = result.getOrNull()
    if (data == null) {
        val error = result.exceptionOrNull()
        notice(error?.let { connectionMessage(it, it.laundryErrorCode()?.name) }
            ?: "İstatistikler yüklenemedi. Biraz sonra tekrar dene.", pink)
        button("Yeniden dene") { load() }
        return
    }
    val hours = data.optJSONArray("hours").counts(24)
    val days = data.optJSONArray("days").counts(7)
    val total = data.optInt("total", -1)
    if (hours == null || days == null || total < 0 || days.sumOf(Int::toLong) != total.toLong() ||
        data.optJSONArray("machines") == null || data.optString("start").isBlank() || data.optString("end").isBlank()) {
        notice("Sunucudan geçerli istatistik alınamadı.", pink)
        button("Yeniden dene") { load() }
        return
    }
    showUsageStatistics(data, hours, days, total)
    button("Verileri yenile", lightSlate, navyTitle) { load() }
}

private fun JSONArray?.counts(size: Int): List<Int>? {
    if (this == null || length() != size) return null
    val values = (0 until size).map { optInt(it, -1) }
    return values.takeIf { list -> list.all { it >= 0 } }
}

private fun MainActivity.showUsageStatistics(data: JSONObject, hours: List<Int>, days: List<Int>, total: Int) {
    val machines = data.items("machines")
    val max = hours.maxOrNull() ?: 0
    val peakHours = hours.indices.filter { max > 0 && hours[it] == max }
    val leader = machines.firstOrNull { it.optInt("count") > 0 }?.optString("name") ?: "—"
    heading("${data.optString("start")} – ${data.optString("end")}", "Pazartesi–Pazar · Türkiye saati")
    stats(listOf(Triple(total.toString(), "Toplam yıkama", green),
        Triple(peakHours.firstOrNull()?.let(::hourLabel) ?: "—", "En yoğun saat", amber)))
    stats(listOf(Triple(leader, "En çok kullanılan", lightSlate),
        Triple(data.optInt("usedMachines").toString(), "Kullanılan makine", green)))
    if (peakHours.size > 1) notice("Eşit yoğunluktaki saatler: " + peakHours.joinToString { hourLabel(it) })
    if (!data.isNull("comparison")) {
        val previous = data.optInt("comparison")
        val delta = total - previous
        val period = if (model.usageWeek == 0) "Bu haftanın şu ana kadarki toplamı" else "Seçilen haftanın toplamı"
        notice("$period · Bir önceki haftanın tamamına göre ${if (delta > 0) "+" else ""}$delta yıkama")
    }
    if (total == 0) notice(if (model.usageWeek == 0) "Bu hafta henüz tamamlanan yıkama kaydı bulunmuyor."
        else "Önceki haftada tamamlanan yıkama kaydı bulunmuyor.")
    val missing = data.optInt("missingStarts")
    if (missing > 0) notice("$missing kaydın başlangıç saati eksik. Bu kayıtlar haftalık toplama dahil.")
    if (data.optInt("invalidRecords") > 0) notice("Bazı geçmiş kayıtları eksik veya geçersiz olduğu için hesaplanamadı.", amber)
    section("En yoğun kullanım saatleri")
    notice("Saatler, seçilen haftada tamamlanan yıkamaların başlangıcına göre hesaplanır.")
    for (group in hours.indices.chunked(6)) {
        usageColumns(group.map(::hourLabel), group.map(hours::get), max, peakHours.map(::hourLabel).toSet())
    }
    section("Makine başına yıkama")
    if (machines.isEmpty()) notice("Bu yurtta gösterilecek makine kaydı bulunmuyor.")
    val lastPage = ((machines.size - 1) / 12).coerceAtLeast(0)
    val page = model.usagePage.coerceIn(0, lastPage)
    val biggest = (machines.firstOrNull()?.optInt("count") ?: 0).coerceAtLeast(1)
    for (machine in machines.drop(12 * page).take(12)) {
        val name = machine.optString("name") + if (machine.optBoolean("archived")) " · Arşiv" else ""
        val count = machine.optInt("count").coerceAtLeast(0)
        add(ui.content, text("$name · $count yıkama", 14))
        val track = LinearLayout(this).apply { background = rounded(lightSlate, dp(8).toFloat()) }
        if (count > 0) {
            val bar = View(this).apply { background = rounded(if (count == biggest) navy else getColor(R.color.nav_active), dp(8).toFloat()) }
            track.addView(bar, LinearLayout.LayoutParams(0, dp(12), count.toFloat()))
            if (biggest > count) track.addView(View(this), LinearLayout.LayoutParams(0, dp(12), (biggest - count).toFloat()))
        }
        add(ui.content, track, 10)
    }
    if (page > 0) button("Önceki makineler", lightSlate, navyTitle) { model.usagePage = page - 1; render() }
    if (page < lastPage) button("Sonraki makineler", lightSlate, navyTitle) { model.usagePage = page + 1; render() }
    section("Günlük yıkama sayısı")
    usageColumns(listOf("Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"), days, days.maxOrNull() ?: 0)
}

private fun hourLabel(hour: Int): String = hour.toString().padStart(2, '0') + ":00"

private fun MainActivity.usageColumns(labels: List<String>, counts: List<Int>, maximum: Int, highlight: Set<String> = emptySet()) {
    val graph = LinearLayout(this).apply { gravity = Gravity.BOTTOM }
    labels.zip(counts).forEach { (label, count) ->
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM
            contentDescription = "$label, $count yıkama"
            isFocusable = true
        }
        column.addView(text(count.toString(), 12).apply { gravity = Gravity.CENTER })
        val height = if (count == 0) 2 else (70.0 * count / maximum.coerceAtLeast(1)).toInt().coerceAtLeast(3)
        column.addView(View(this).apply {
            background = rounded(if (label in highlight) amber else navy, dp(5).toFloat())
        }, LinearLayout.LayoutParams(-1, dp(height)).apply { marginStart = dp(4); marginEnd = dp(4) })
        column.addView(text(label, 11, getColor(R.color.muted)).apply { gravity = Gravity.CENTER })
        graph.addView(column, LinearLayout.LayoutParams(0, -2, 1f))
    }
    add(ui.content, graph, 12)
}
