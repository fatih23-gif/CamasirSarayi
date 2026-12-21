package com.camasirsarayi.app

import androidx.lifecycle.ViewModel
import androidx.lifecycle.MutableLiveData
import org.json.JSONObject

internal class LaundryViewModel : ViewModel() {
    var usageWeek = 0
    var usagePage = 0
    var usageKey = ""
    var usageRequestId = 0L
    val usageResult = MutableLiveData<Result<JSONObject>?>()
    var page = "welcome"
    val back = mutableListOf<String>()
    var state = JSONObject()
    var catalog = emptyList<JSONObject>()
    var managerDorms = emptyList<JSONObject>()
    var managerEmailUnverified: Boolean? = null
    var staffStatus = ""
    var kykStaffStatus = false
    var publicDorms: List<org.json.JSONObject>? = null
    var dormSearch = ""
    var pendingInvite = ""
    var kykInvitations = emptyList<org.json.JSONObject>()
    var staffReviewDorm = ""
    var staffApplications = emptyList<org.json.JSONObject>()
    var dorm: JSONObject? = null
    var machineId = ""
    var roomId = ""
    var filter = ""
    var inboxFilter = 0
    var inboxDate = ""
    var inboxLimit = 20
    var historyMonthOffset = 0
    var historyDate = ""
    var name = ""
    var email = ""
    var busy = false
    var adminSignIn = false
    var appleDeletion = false
    var editing = false
    var offline = false
    var receivedAt = 0L
    var lastUpdate = 0L
}
