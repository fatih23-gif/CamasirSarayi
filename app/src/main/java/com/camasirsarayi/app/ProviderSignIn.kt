package com.camasirsarayi.app

import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.lifecycle.lifecycleScope
import com.google.android.gms.tasks.Task
import com.google.firebase.auth.AuthResult
import com.google.firebase.auth.OAuthCredential
import com.google.firebase.auth.OAuthProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private fun appleProvider() = OAuthProvider.newBuilder("apple.com").apply {
    setScopes(listOf("email", "name"))
    addCustomParameter("locale", "tr")
}.build()

internal fun MainActivity.clearProviderSession() {
    if (demo) return
    lifecycleScope.launch {
        try {
            CredentialManager.create(this@clearProviderSession).clearCredentialState(ClearCredentialStateRequest())
        } catch (error: CancellationException) {
            throw error
        } catch (_: androidx.credentials.exceptions.ClearCredentialException) {
            // Firebase oturumu zaten kapatıldı.
        }
    }
}

internal fun MainActivity.deleteSignedInAccount() {
    val auth = repo.auth
    val user = auth?.currentUser
    if (auth == null || user == null || user.providerData.none { it.providerId == "apple.com" }) {
        request("deleteAccount") { signOut() }
        return
    }
    request("deleteAccount", mapOf("preview" to true)) {
        model.busy = true
        model.appleDeletion = true
        finishAppleDeletion(user.startActivityForReauthenticateWithProvider(this, appleProvider()))
    }
}

private fun MainActivity.finishAppleDeletion(task: Task<AuthResult>) {
    val auth = repo.auth ?: return
    task.addOnCompleteListener { result ->
        if (isDestroyed) return@addOnCompleteListener
        model.appleDeletion = false
        val token = if (result.isSuccessful) (result.result.credential as? OAuthCredential)?.accessToken else null
        if (token.isNullOrEmpty()) {
            model.busy = false
            if (!isDestroyed) message("Hesabını silmek için Apple doğrulamasını tamamla.")
            return@addOnCompleteListener
        }
        auth.revokeAccessToken(token).addOnCompleteListener { revoked ->
            model.busy = false
            if (isDestroyed) return@addOnCompleteListener
            if (revoked.isSuccessful) request("deleteAccount") { signOut() }
            else message("Apple erişimi iptal edilemedi. Hesap silinmedi.")
        }
    }
}
