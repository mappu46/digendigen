<script setup lang="ts">
const studio = useStudio()
const { text: t, textWith: tw } = useLang()

const saving = ref(false)

const savedToken = computed(() => studio.settings.value?.digenToken ?? '')

const credit = computed(() => studio.credit.value)
const creditLoading = ref(false)
const showCreditPopup = ref(false)

const showLoginHint = ref(false)

const freeCount = computed(() => credit.value?.remained ?? null)
const premiumCount = computed(() => credit.value?.premiumRemained ?? null)

const reward = computed(() => studio.reward.value)
const rewardClaiming = ref(false)

const rewardClaimable = computed(() => studio.rewardClaimable.value)

const rewardCountdown = ref('')

/** Label shown beside the claim button: either "available" or the time left. */
const rewardStateLabel = computed(() => {
  if (rewardClaimable.value) return t('credentials.rewardClaimable')
  const next = reward.value?.nextRewardAt
  if (!next) return t('credentials.rewardClaimable')
  const unlock = new Date(next).getTime()
  if (Number.isNaN(unlock)) return t('credentials.rewardClaimable')
  return tw('credentials.rewardCooldown', { time: rewardCountdown.value })
})

const lastClaimLabel = computed(() => {
  const last = reward.value?.lastRewardAt
  if (!last) return t('credentials.rewardNeverClaimed')
  const date = new Date(last)
  return Number.isNaN(date.getTime()) ? last : date.toLocaleString()
})

/** Keep the cooldown countdown ticking while the bonus is still on cooldown. */
let countdownTimer: ReturnType<typeof setInterval> | null = null
function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${h}:${pad(m)}:${pad(s)}`
}
function updateCountdown() {
  const next = reward.value?.nextRewardAt
  if (!next || rewardClaimable.value) {
    rewardCountdown.value = ''
    return
  }
  const unlock = new Date(next).getTime()
  rewardCountdown.value = Number.isNaN(unlock) ? '' : formatCountdown(unlock - Date.now())
}

watch(rewardClaimable, (claimable) => {
  if (claimable) {
    rewardCountdown.value = ''
    if (countdownTimer) {
      clearInterval(countdownTimer)
      countdownTimer = null
    }
  } else {
    updateCountdown()
    if (!countdownTimer) {
      countdownTimer = setInterval(updateCountdown, 1000)
    }
  }
})

async function claimReward() {
  if (rewardClaiming.value) return
  rewardClaiming.value = true
  await studio.claimReward()
  rewardClaiming.value = false
  updateCountdown()
}

const expiredLabel = computed(() => {
  const raw = credit.value?.expiredAt
  if (!raw) return ''
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString()
})

/**
 * Bookmarklet one-liner, generated at render so the URL tracks whatever host
 * the user opened the app on. It reads the digen_token cookie on the digen.ai
 * tab it runs from, then POSTs to /api/digen-login here. Escaped as an HTML
 * attribute by Vue automatically.
 */
const loginBookmarklet = computed(() => {
  const target = typeof window === 'undefined' ? 'http://localhost:3000' : window.location.origin
  const body = `(function(){var m=document.cookie.match(/(?:^|;\\s*)digen_token=([^;]+)/);if(!m){alert('Digen Render: no digen_token cookie found. Log in to digen.ai first.');return;}var t=decodeURIComponent(m[1]);fetch('${target}/api/digen-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:t})}).then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d}})}).then(function(x){if(x.ok&&x.d.ok){var w=x.d.expiredAt?new Date(x.d.expiredAt).toLocaleString():'unknown';alert('Digen Render: logged in as user '+x.d.userId+'\\nToken expires: '+w)}else{alert('Digen Render: login failed — '+(x.d&&x.d.statusMessage?x.d.statusMessage:'unknown error'))}}).catch(function(e){alert('Digen Render: cannot reach ${target} — '+e.message)})})()`
  return `javascript:${body}`
})

const loginUserId = computed(() => {
  const token = savedToken.value
  if (!token) return ''
  return token.split(':')[1] || ''
})

/**
 * When the user clicks "Login with Digen", wait for the token to appear via the
 * 4s state poll. The moment it does, flash success and clear the waiting flag.
 */
watch(
  savedToken,
  async (value, previous) => {
    if (studio.awaitingLogin.value && value && value !== previous) {
      studio.cancelLogin()
      showLoginHint.value = false
      studio.flash('ok', tw('credentials.loginOk', { user: value.split(':')[1] || '?' }))
      await fetchCreditNow()
    }
  },
)

// Grab an initial count once the page has state (and a token) to work with.
onMounted(async () => {
  if (!studio.settings.value) await studio.loadState()
  await fetchCreditNow()
  await studio.refreshReward()
  updateCountdown()
})

onBeforeUnmount(() => {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
})

async function openCreditPopup() {
  showCreditPopup.value = true
  await fetchCreditNow()
}

async function fetchCreditNow() {
  creditLoading.value = true
  await studio.refreshCredit()
  creditLoading.value = false
}

/** Clear the saved token: the Login button becomes available again. */
async function logout() {
  if (saving.value) return
  saving.value = true
  const ok = await studio.saveSettings({ clearAuth: true })
  if (ok) {
    studio.credit.value = null
    studio.flash('ok', t('credentials.loggedOut'))
  }
  saving.value = false
}
</script>

<template>
  <section class="panel p-4">
    <div class="mb-3 flex items-center justify-between gap-2">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-300">{{ t('credentials.title') }}</h2>
      <ReloadButton
        :label="t('credentials.reload')"
        :busy="studio.reloading.value"
        @reload="studio.reloadState()"
      />
    </div>

    <!-- Tokens counted: free (white) + premium (gold). Click for details. -->
    <button
      type="button"
      class="mb-3 flex w-full items-center justify-between gap-2 rounded-md border border-ink-700 bg-ink-900/60 px-3 py-2 text-left transition-colors hover:border-ink-500"
      :disabled="!savedToken"
      :title="t('credentials.tokensTitle')"
      @click="openCreditPopup"
    >
      <span class="text-[11px] font-semibold uppercase tracking-wider text-ink-400">{{ t('credentials.tokensLabel') }}</span>
      <span class="flex items-center gap-3">
        <span class="flex items-center gap-1.5">
          <span class="inline-block h-2 w-2 rounded-full bg-white" />
          <span class="font-mono text-sm text-white">
            {{ freeCount === null ? '—' : freeCount.toLocaleString() }}
          </span>
        </span>
        <span class="flex items-center gap-1.5">
          <span class="inline-block h-2 w-2 rounded-full bg-amber-300" />
          <span class="font-mono text-sm text-amber-300">
            {{ premiumCount === null ? '—' : premiumCount.toLocaleString() }}
          </span>
        </span>
      </span>
    </button>

    <!-- Daily check-in bonus: green when claimable, gray during the 24h cooldown. -->
    <div
      v-if="savedToken"
      class="mb-3 rounded-md border px-3 py-2"
      :class="
        rewardClaimable
          ? 'border-mint-500/40 bg-mint-500/10'
          : 'border-ink-700 bg-ink-900/40'
      "
      :title="t('credentials.rewardTitle')"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
            {{ t('credentials.rewardTitle') }}
          </p>
          <p class="text-[11px]" :class="rewardClaimable ? 'text-mint-400' : 'text-ink-400'">
            {{ rewardStateLabel }}
          </p>
          <p class="mt-0.5 text-[10px] text-ink-500">
            {{ t('credentials.rewardLastClaim') }}: {{ lastClaimLabel }}
          </p>
        </div>
        <button
          type="button"
          class="shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors"
          :class="
            rewardClaimable
              ? 'bg-mint-500 text-ink-950 hover:bg-mint-400'
              : 'cursor-not-allowed bg-ink-700 text-ink-500'
          "
          :disabled="!rewardClaimable || rewardClaiming"
          @click="claimReward"
        >
          {{ rewardClaiming ? t('credentials.rewardClaiming') : t('credentials.rewardClaim') }}
        </button>
      </div>
      <p v-if="studio.rewardError.value" class="mt-1 text-[10px] text-rose-glow">
        {{ studio.rewardError.value }}
      </p>
    </div>

    <!-- Credit details popup -->
    <div
      v-if="showCreditPopup"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      @click.self="showCreditPopup = false"
    >
      <div class="w-full max-w-sm rounded-lg border border-ink-700 bg-ink-900 p-5 shadow-xl">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="text-sm font-semibold text-ink-100">{{ t('credentials.detailsTitle') }}</h3>
          <button
            type="button"
            class="rounded px-2 py-1 text-xs text-ink-400 hover:bg-ink-800 hover:text-ink-200"
            @click="showCreditPopup = false"
          >
            ✕
          </button>
        </div>

        <div v-if="creditLoading" class="py-4 text-center text-xs text-ink-400">{{ t('shared.loading') }}</div>

        <template v-else-if="credit">
          <div class="mb-3 grid grid-cols-2 gap-3">
            <div class="rounded-md border border-ink-700 px-3 py-2">
              <p class="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-ink-400">
                <span class="inline-block h-2 w-2 rounded-full bg-white" /> {{ t('credentials.creditFree') }}
              </p>
              <p class="font-mono text-lg text-white">{{ credit.remained.toLocaleString() }}</p>
            </div>
            <div class="rounded-md border border-ink-700 px-3 py-2">
              <p class="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-ink-400">
                <span class="inline-block h-2 w-2 rounded-full bg-amber-300" /> {{ t('credentials.creditPremium') }}
              </p>
              <p class="font-mono text-lg text-amber-300">{{ credit.premiumRemained.toLocaleString() }}</p>
            </div>
          </div>

          <dl class="space-y-2 text-xs">
            <div class="flex justify-between gap-3">
              <dt class="text-ink-400">{{ t('credentials.creditExpired') }}</dt>
              <dd class="text-right text-ink-200">{{ expiredLabel || '—' }}</dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-ink-400">{{ t('credentials.creditPackage') }}</dt>
              <dd class="text-right text-ink-200">{{ credit.rechargeType || '—' }}</dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-ink-400">{{ t('credentials.creditStatus') }}</dt>
              <dd class="text-right">
                <span
                  class="rounded-full px-2 py-0.5 text-[10px]"
                  :class="
                    credit.subscribeStatus === 'active'
                      ? 'bg-mint-500/15 text-mint-400'
                      : 'bg-amber-glow/15 text-amber-glow'
                  "
                >
                  {{ credit.subscribeStatus || '—' }}
                </span>
              </dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-ink-400">{{ t('credentials.creditPeriod') }}</dt>
              <dd class="text-right text-ink-200">{{ credit.periodType || '—' }}</dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-ink-400">{{ t('credentials.creditMember') }}</dt>
              <dd class="text-right text-ink-200">{{ credit.isMember ? t('credentials.creditYes') : t('credentials.creditNo') }}</dd>
            </div>
          </dl>

          <p v-if="studio.creditFetchedAt.value" class="mt-3 text-[10px] text-ink-500">
            {{ t('credentials.creditUpdated') }} {{ new Date(studio.creditFetchedAt.value).toLocaleTimeString() }}
          </p>
        </template>

        <div v-else class="py-4 text-center text-xs text-rose-glow">
          {{ studio.creditError.value || t('credentials.creditError') }}
        </div>

        <button
          type="button"
          class="btn-primary mt-4 w-full"
          :disabled="creditLoading"
          @click="fetchCreditNow"
        >
          {{ creditLoading ? t('shared.refreshing') : t('shared.refresh') }}
        </button>
      </div>
    </div>

    <div v-if="studio.loadError.value" class="mb-3 rounded-md border border-rose-glow/30 bg-rose-glow/10 px-2.5 py-2 text-[11px] text-rose-glow">
      {{ t('credentials.loadError') }}: {{ studio.loadError.value }}
    </div>

    <!-- One-click login via bookmarklet. Only one button: Login or Logout. -->
    <div class="rounded-md border border-ink-700 bg-ink-900/40 p-3">
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p v-if="savedToken" class="truncate text-xs text-mint-400">
            {{ tw('credentials.loggedInAs', { user: loginUserId }) }}
          </p>
          <p v-else class="text-xs text-ink-400">{{ t('credentials.notLoggedIn') }}</p>
        </div>
        <button
          v-if="savedToken"
          type="button"
          class="btn-danger shrink-0 py-1.5 text-xs"
          :disabled="saving"
          @click="logout"
        >
          {{ t('credentials.logout') }}
        </button>
        <button
          v-else
          type="button"
          class="btn-primary shrink-0 py-1.5 text-xs"
          @click="showLoginHint = !showLoginHint"
        >
          {{ t('credentials.loginWithDigen') }}
        </button>
      </div>

      <div v-if="showLoginHint && !savedToken" class="mt-3 space-y-2 border-t border-ink-700 pt-3">
        <p class="text-[11px] leading-relaxed text-ink-300">
          <span class="font-semibold text-ink-200">{{ t('credentials.step1') }}</span>
        </p>
        <a
          :href="loginBookmarklet"
          class="block cursor-grab rounded-md border border-brand-500/50 bg-brand-500/10 px-3 py-2 text-center text-xs font-semibold text-brand-500 hover:bg-brand-500/20"
          :title="t('credentials.bookmarkletTitle')"
          @click.prevent
        >
          {{ t('credentials.bookmarklet') }}
        </a>
        <p class="text-[11px] leading-relaxed text-ink-300">
          {{ t('credentials.step2') }}
        </p>
        <p
          v-if="studio.awaitingLogin.value"
          class="rounded border border-amber-glow/30 bg-amber-glow/10 px-2 py-1.5 text-[11px] text-amber-glow"
        >
          {{ t('credentials.awaitingLogin') }}
          <button
            type="button"
            class="ml-1 underline hover:text-ink-100"
            @click="studio.cancelLogin(); showLoginHint = false"
          >
            {{ t('credentials.awaitingCancel') }}
          </button>
        </p>
      </div>
    </div>
  </section>
</template>
