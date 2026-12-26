package com.camasirsarayi.app

import android.graphics.Color
import android.graphics.Typeface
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

    // Modern segmented week toggle (Bu Hafta | Önceki Hafta)
    val toggle = LinearLayout(this).apply {
        background = rounded(lightSlate, dp(14).toFloat())
        setPadding(dp(4), dp(4), dp(4), dp(4))
    }
    listOf("Bu Hafta", "Önceki Hafta").forEachIndexed { idx, label ->
        val active = week == idx
        toggle.addView(text(label, 13, if (active) Color.WHITE else navyTitle).apply {
            gravity = Gravity.CENTER
            minHeight = dp(40)
            setTypeface(typeface, if (active) Typeface.BOLD else Typeface.NORMAL)
            background = if (active) rounded(navy, dp(11).toFloat()) else null
            setOnClickListener {
                if (model.usageWeek != idx) {
                    model.usageWeek = idx
                    model.usagePage = 0
                    render()
                }
            }
        }, LinearLayout.LayoutParams(0, -2, 1f))
    }
    add(ui.content, toggle, 10)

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
    button("Verileri Yenile", lightSlate, navyTitle) { load() }
}

private fun JSONArray?.counts(size: Int): List<Int>? {
    if (this == null || length() != size) return null
    val values = (0 until size).map { optInt(it, -1) }
    return values.takeIf { list -> list.all { it >= 0 } }
}

private fun MainActivity.statsCard(title: String, subtitle: String? = null): LinearLayout {
    val card = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(getColor(R.color.card), dp(16).toFloat(), getColor(R.color.line))
        setPadding(dp(14), dp(14), dp(14), dp(12))
    }
    card.addView(text(title, 15, getColor(R.color.ink)).apply {
        setTypeface(typeface, Typeface.BOLD)
    })
    if (!subtitle.isNullOrBlank()) {
        card.addView(text(subtitle, 12, getColor(R.color.muted)).apply {
            setPadding(0, dp(2), 0, dp(8))
        })
    } else {
        card.addView(View(this), LinearLayout.LayoutParams(-1, dp(8)))
    }
    add(ui.content, card, 10)
    return card
}

private fun MainActivity.showUsageStatistics(data: JSONObject, hours: List<Int>, days: List<Int>, total: Int) {
    val machines = data.items("machines")
    val max = hours.maxOrNull() ?: 0
    val peakHours = hours.indices.filter { max > 0 && hours[it] == max }
    val leader = machines.firstOrNull { it.optInt("count") > 0 }?.optString("name") ?: "—"

    val headerCard = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(navy, dp(16).toFloat())
        setPadding(dp(16), dp(14), dp(16), dp(14))
    }
    headerCard.addView(text(if (model.usageWeek == 0) "BU HAFTA ÖZETİ" else "ÖNCEKİ HAFTA ÖZETİ", 11, Color.rgb(186, 214, 247)).apply {
        setTypeface(typeface, Typeface.BOLD)
    })
    headerCard.addView(text("${data.optString("start")} – ${data.optString("end")}", 17, Color.WHITE).apply {
        setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(2), 0, dp(2))
    })
    val comparisonText = if (!data.isNull("comparison")) {
        val delta = total - data.optInt("comparison")
        "Pazartesi–Pazar · Önceki haftaya göre ${if (delta > 0) "+" else ""}$delta yıkama"
    } else "Pazartesi–Pazar · Türkiye saati"
    headerCard.addView(text(comparisonText, 12, Color.rgb(214, 228, 245)))
    add(ui.content, headerCard, 10)

    stats(listOf(
        Triple(total.toString(), "Toplam Yapılan Yıkama Sayısı", green),
        Triple(peakHours.firstOrNull()?.let(::hourLabel) ?: "—", "Makinelerin En Yoğun Kullanıldığı Saat", amber),
    ))
    stats(listOf(
        Triple(leader, "En Çok Kullanılan Makine", lightSlate),
        Triple(data.optInt("usedMachines").toString(), "Kullanım Yapılan Makine Sayısı", green),
    ))

    if (peakHours.size > 1) notice("Eşit yoğunluktaki saatler: " + peakHours.joinToString { hourLabel(it) })
    if (total == 0) notice(if (model.usageWeek == 0) "Bu hafta henüz tamamlanan yıkama kaydı bulunmuyor."
        else "Önceki haftada tamamlanan yıkama kaydı bulunmuyor.")
    val missing = data.optInt("missingStarts")
    if (missing > 0) notice("$missing kaydın başlangıç saati eksik. Bu kayıtlar haftalık toplama dahil.")
    if (data.optInt("invalidRecords") > 0) notice("Bazı geçmiş kayıtları eksik veya geçersiz olduğu için hesaplanamadı.", amber)

    // Günlük yıkama grafiği (kart içinde)
    val dailyCard = statsCard("Günlük Yıkama Dağılımı", "Haftanın günlerine göre tamamlanan yıkamalar")
    usageColumns(listOf("Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"), days, days.maxOrNull() ?: 0, parent = dailyCard)

    // Makine başına yıkama (kart içinde)
    val machineCard = statsCard("Makine Başına Yıkama", if (machines.isEmpty()) "Gösterilecek makine kaydı yok" else "${machines.size} makine · En çok kullanılandan aza")
    val lastPage = ((machines.size - 1) / 12).coerceAtLeast(0)
    val page = model.usagePage.coerceIn(0, lastPage)
    val biggest = (machines.firstOrNull()?.optInt("count") ?: 0).coerceAtLeast(1)
    for (machine in machines.drop(12 * page).take(12)) {
        val name = machine.optString("name") + if (machine.optBoolean("archived")) " · Arşiv" else ""
        val count = machine.optInt("count").coerceAtLeast(0)
        val rowHead = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        rowHead.addView(text(name, 13, getColor(R.color.ink)).apply {
            setTypeface(typeface, if (count == biggest && count > 0) Typeface.BOLD else Typeface.NORMAL)
        }, LinearLayout.LayoutParams(0, -2, 1f))
        rowHead.addView(text("$count yıkama", 12, if (count > 0) navyTitle else getColor(R.color.muted)).apply {
            setTypeface(typeface, Typeface.BOLD)
            background = rounded(if (count == biggest && count > 0) green else lightSlate, dp(10).toFloat())
            setPadding(dp(8), dp(2), dp(8), dp(2))
        })
        machineCard.addView(rowHead, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })

        val track = LinearLayout(this).apply { background = rounded(lightSlate, dp(6).toFloat()) }
        if (count > 0) {
            val bar = View(this).apply { background = rounded(if (count == biggest) navy else getColor(R.color.nav_active), dp(6).toFloat()) }
            track.addView(bar, LinearLayout.LayoutParams(0, dp(10), count.toFloat()))
            if (biggest > count) track.addView(View(this), LinearLayout.LayoutParams(0, dp(10), (biggest - count).toFloat()))
        } else {
            track.addView(View(this), LinearLayout.LayoutParams(-1, dp(10)))
        }
        machineCard.addView(track, LinearLayout.LayoutParams(-1, dp(10)).apply { topMargin = dp(4); bottomMargin = dp(4) })
    }
    if (page > 0) button("Önceki makineler", lightSlate, navyTitle) { model.usagePage = page - 1; render() }
    if (page < lastPage) button("Sonraki makineler", lightSlate, navyTitle) { model.usagePage = page + 1; render() }

    // Saatlik yoğunluk (kart içinde)
    val hourlyCard = statsCard("Saatlik Yoğunluk", "Yıkama başlangıç saatine göre dağılım (en yoğun saat vurgulu)")
    val peakSet = peakHours.map(::hourLabel).toSet()
    for (group in hours.indices.chunked(6)) {
        usageColumns(group.map(::hourLabel), group.map(hours::get), max, peakSet, parent = hourlyCard)
    }
}

private fun hourLabel(hour: Int): String = hour.toString().padStart(2, '0') + ":00"

private fun MainActivity.usageColumns(
    labels: List<String>,
    counts: List<Int>,
    maximum: Int,
    highlight: Set<String> = emptySet(),
    parent: LinearLayout = ui.content,
) {
    val graph = LinearLayout(this).apply {
        gravity = Gravity.BOTTOM
        setPadding(0, dp(4), 0, dp(6))
    }
    labels.zip(counts).forEach { (label, count) ->
        val isPeak = label in highlight && count > 0
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM
            contentDescription = "$label, $count yıkama"
            isFocusable = true
        }
        column.addView(text(count.toString(), 11, if (count > 0) getColor(R.color.ink) else getColor(R.color.muted)).apply {
            gravity = Gravity.CENTER
            if (isPeak) setTypeface(typeface, Typeface.BOLD)
        })
        val height = if (count == 0) 3 else (64.0 * count / maximum.coerceAtLeast(1)).toInt().coerceAtLeast(6)
        val barColor = when {
            isPeak -> amber
            count > 0 -> navy
            else -> lightSlate
        }
        column.addView(View(this).apply {
            background = rounded(barColor, dp(6).toFloat())
        }, LinearLayout.LayoutParams(-1, dp(height)).apply { marginStart = dp(5); marginEnd = dp(5); topMargin = dp(2); bottomMargin = dp(3) })
        column.addView(text(label, 10, if (isPeak) navyTitle else getColor(R.color.muted)).apply {
            gravity = Gravity.CENTER
            if (isPeak) setTypeface(typeface, Typeface.BOLD)
        })
        graph.addView(column, LinearLayout.LayoutParams(0, -2, 1f))
    }
    parent.addView(graph, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(4) })
}
