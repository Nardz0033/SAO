import { supabase } from './supabase'

export function browserPushSupport() {
  if (typeof window === 'undefined' || !window.isSecureContext) return 'Browser push requires a secure HTTPS page.'
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return 'This browser or device does not support browser push. In-app notifications remain available.'
  }
  return null
}

export async function hasBrowserPushSubscription(userId: string) {
  if (browserPushSupport() || !supabase || Notification.permission !== 'granted') return false
  const registration = await navigator.serviceWorker.getRegistration('/')
  const subscription = await registration?.pushManager.getSubscription()
  if (!subscription) return false
  const { data } = await supabase.from('push_subscriptions').select('id').eq('user_id', userId).eq('endpoint', subscription.endpoint).maybeSingle()
  return Boolean(data)
}

export async function enableBrowserPush(userId: string, publicKey: string) {
  const unsupported = browserPushSupport()
  if (unsupported) throw new Error(unsupported)
  if (!supabase) throw new Error('Supabase is not configured.')
  if (Notification.permission === 'denied') {
    throw new Error('Browser notifications are blocked. Allow them for SAOConnect in your browser settings, then try again.')
  }

  const permission = Notification.permission === 'granted'
    ? 'granted'
    : await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Browser notification permission was not granted.')

  const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decodeBase64Url(publicKey),
  })
  const serialized = subscription.toJSON()
  const keys = serialized.keys
  if (!serialized.endpoint || !keys?.p256dh || !keys.auth) {
    await subscription.unsubscribe()
    throw new Error('The browser returned an incomplete push subscription. Please try again.')
  }

  const { error: saveError } = await supabase.from('push_subscriptions').upsert({
    user_id: userId,
    endpoint: serialized.endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    expires_at: serialized.expirationTime ? new Date(serialized.expirationTime).toISOString() : null,
  }, { onConflict: 'user_id,endpoint' })
  if (saveError) {
    await subscription.unsubscribe()
    throw new Error(`Push subscription could not be saved: ${saveError.message}`)
  }

  const { error: preferenceError } = await supabase.from('notification_preferences').upsert({
    user_id: userId,
    browser_push_enabled: true,
  }, { onConflict: 'user_id' })
  if (preferenceError) {
    await supabase.from('push_subscriptions').delete().eq('user_id', userId).eq('endpoint', serialized.endpoint)
    await subscription.unsubscribe()
    throw new Error(`Push preference could not be saved: ${preferenceError.message}`)
  }
}

export async function disableBrowserPush(userId: string) {
  if (!supabase) throw new Error('Supabase is not configured.')
  const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : undefined
  const subscription = await registration?.pushManager.getSubscription()
  if (subscription) {
    const { error } = await supabase.from('push_subscriptions').delete().eq('user_id', userId).eq('endpoint', subscription.endpoint)
    if (error) throw new Error(`Push subscription could not be removed: ${error.message}`)
    await subscription.unsubscribe()
  }

  const { count, error: countError } = await supabase.from('push_subscriptions').select('id', { count: 'exact', head: true }).eq('user_id', userId)
  if (countError) throw new Error(`Push setting could not be checked: ${countError.message}`)
  if (count === 0) {
    const { error } = await supabase.from('notification_preferences').upsert({ user_id: userId, browser_push_enabled: false }, { onConflict: 'user_id' })
    if (error) throw new Error(`Push preference could not be saved: ${error.message}`)
  }
}

function decodeBase64Url(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0))
}
