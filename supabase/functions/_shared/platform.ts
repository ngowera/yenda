import { createClient } from 'npm:@supabase/supabase-js@2'

const url = Deno.env.get('SUPABASE_URL')!
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? (() => {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS')
  return keys ? JSON.parse(keys).default : ''
})()
const publicKey = Deno.env.get('SUPABASE_ANON_KEY') ?? (() => {
  const keys = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')
  return keys ? JSON.parse(keys).default : ''
})()

export const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
const authClient = createClient(url, publicKey, { auth: { persistSession: false, autoRefreshToken: false } })
export const projectUrl = url
export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

export function json(data: unknown, status = 200, extra: HeadersInit = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extra } })
}

export async function signedInUser(req: Request) {
  const authorization = req.headers.get('Authorization') || ''
  const token = authorization.replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await authClient.auth.getUser(token)
  return error ? null : data.user
}

export async function vaultStore(secret: string, name: string) {
  const { data, error } = await admin.rpc('yenda_store_secret', { p_secret: secret, p_name: name })
  if (error) throw error
  return data as string
}

export async function vaultRead(id: string) {
  const { data, error } = await admin.rpc('yenda_read_secret', { p_id: id })
  if (error || !data) throw error ?? new Error('Stored credential is unavailable')
  return data as string
}

export async function paypalToken(clientId: string, clientSecret: string, environment: string) {
  const base = environment === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'
  const response = await fetch(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok || !body.access_token) throw new Error(body.error_description || body.message || 'PayPal rejected these credentials')
  return { base, token: body.access_token as string }
}

export async function paypalAccount(userId: string, environment: 'test' | 'live') {
  const { data, error } = await admin.from('provider_accounts').select('id,client_id,client_secret_vault_id,webhook_id')
    .eq('user_id', userId).eq('provider', 'paypal').eq('environment', environment).maybeSingle()
  if (error) throw error
  if (!data) throw new Error(`PayPal ${environment === 'test' ? 'Sandbox' : 'Live'} is not connected`)
  const clientSecret = await vaultRead(data.client_secret_vault_id)
  return { ...data, clientSecret }
}

export async function providerAccount(userId: string, provider: 'paypal'|'paychangu'|'malipo', environment: 'test'|'live') {
  const {data,error} = await admin.from('provider_accounts').select('id,provider,environment,client_id,client_secret_vault_id,webhook_id,webhook_secret_vault_id')
    .eq('user_id',userId).eq('provider',provider).eq('environment',environment).maybeSingle()
  if(error) throw error
  if(!data) throw new Error(`${provider} ${environment==='test'?'Sandbox':'Live'} is not connected`)
  const credential = await vaultRead(data.client_secret_vault_id)
  const webhookSecret = data.webhook_secret_vault_id ? await vaultRead(data.webhook_secret_vault_id) : null
  return {...data,credential,webhookSecret}
}

export function apiSecret(prefix: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const value = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  return `${prefix}${value}`
}

export async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}
