import { createClient } from 'npm:@supabase/supabase-js@2.57.4'
import * as WebPush from 'npm:@portable/web-push@0.2.0'

type NotificationRow = {
  id: string
  recipient_id: string
  title: string
  message: string
  notification_type: string
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-push-secret',
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const secret = Deno.env.get('PUSH_WEBHOOK_SECRET')
  const suppliedSecret = request.headers.get('x-push-secret')
  if (!secret || !suppliedSecret || !constantTimeEquals(secret, suppliedSecret)) {
    return json({ error: 'Unauthorized' }, 401)
  }

  const publicKey = Deno.env.get('PUSH_VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('PUSH_VAPID_PRIVATE_KEY')
  if (!publicKey || !privateKey) return json({ error: 'Push delivery is not configured' }, 503)

  let body: { type?: string; table?: string; schema?: string; record?: NotificationRow }
  try { body = await request.json() } catch { return json({ error: 'Invalid payload' }, 400) }
  const item = body.record
  if (body.type !== 'INSERT' || body.table !== 'notifications' || body.schema !== 'public' ||
      !item?.id || !item.recipient_id || !item.title || !item.message) {
    return json({ error: 'Invalid notification event' }, 400)
  }

  const serviceClient = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  )
  const [{ data: preference }, { data: subscriptions, error }] = await Promise.all([
    serviceClient.from('notification_preferences').select('browser_push_enabled').eq('user_id', item.recipient_id).maybeSingle(),
    serviceClient.from('push_subscriptions').select('id,endpoint,p256dh,auth').eq('user_id', item.recipient_id).limit(50),
  ])
  if (!preference?.browser_push_enabled || error || !subscriptions?.length) {
    if (error) console.error('Push subscription lookup failed', error.message)
    return json({ sent: 0 })
  }

  const vapid = {
    subject: Deno.env.get('PUSH_VAPID_SUBJECT') || 'https://sao-snowy.vercel.app/',
    publicKey,
    privateKey,
  }
  const payload = JSON.stringify({ title: item.title, body: item.message, tag: item.id, url: `/?notification_id=${encodeURIComponent(item.id)}` })
  const outcomes = await Promise.allSettled(subscriptions.map(async (subscription) => {
    if (!isAllowedPushEndpoint(subscription.endpoint)) {
      await serviceClient.from('push_subscriptions').delete().eq('id', subscription.id)
      return 'removed'
    }
    try {
      const result = await WebPush.send({
        subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        payload,
        vapid,
        ttl: 60 * 60 * 24,
        urgency: 'normal',
      })
      if (result.kind === 'gone') {
        await serviceClient.from('push_subscriptions').delete().eq('id', subscription.id)
        return 'expired'
      }
      return 'sent'
    } catch (error) {
      console.error('Web Push delivery failed', error instanceof Error ? error.message : 'Unknown error')
      return 'failed'
    }
  }))
  return json({ sent: outcomes.filter(outcome => outcome.status === 'fulfilled' && outcome.value === 'sent').length })
})

function isAllowedPushEndpoint(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase()
    return host === 'fcm.googleapis.com' || host.endsWith('.push.services.mozilla.com') ||
      host === 'push.services.mozilla.com' || host.endsWith('.notify.windows.com') ||
      host === 'web.push.apple.com' || host.endsWith('.push.apple.com')
  } catch { return false }
}

function constantTimeEquals(left: string, right: string) {
  const encoder = new TextEncoder()
  const a = encoder.encode(left)
  const b = encoder.encode(right)
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i]
  return mismatch === 0
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}
