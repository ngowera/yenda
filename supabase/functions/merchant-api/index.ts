import { admin, apiSecret, json, paypalAccount, paypalToken, projectUrl, sha256, signedInUser, vaultRead, vaultStore } from '../_shared/platform.ts'
import { emitMerchantEvent } from '../_shared/merchant-webhooks.ts'

async function saveProviderSecret(secret: string, name: string, existingId?: string | null) {
  if (!existingId) return await vaultStore(secret, name)
  const { error } = await admin.rpc('yenda_update_secret', { p_id: existingId, p_secret: secret, p_name: name })
  if (error) throw error
  return existingId
}

async function paypalRequest(base: string, token: string, path: string, method: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.message || data.error_description || `PayPal API returned ${response.status}`)
  return data
}

async function issueKeyPair(userId: string, appId: string) {
  const publishable = apiSecret('pk_yenda_')
  const secret = apiSecret('sk_yenda_')
  const { error } = await admin.rpc('yenda_replace_universal_api_key_pair', {
    p_user_id: userId,
    p_app_id: appId,
    p_publishable_prefix: publishable.slice(0, 18),
    p_publishable_hash: await sha256(publishable),
    p_secret_prefix: secret.slice(0, 18),
    p_secret_hash: await sha256(secret),
  })
  if (error) throw error
  return { publishable, secret }
}

async function createPaypalPlan(userId:string,environment:'test'|'live',label:string,amount:number,currency:string,billingInterval:'monthly'|'yearly') {
  const account = await paypalAccount(userId,environment)
  const {base,token} = await paypalToken(account.client_id,account.clientSecret,environment)
  const request = async (path:string,payload:unknown) => {
    const response = await fetch(`${base}${path}`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','PayPal-Request-Id':`yenda-${crypto.randomUUID()}`},body:JSON.stringify(payload)})
    const result = await response.json().catch(()=>({}))
    if(!response.ok) throw new Error(result.message || `PayPal returned ${response.status}`)
    return result
  }
  const product = await request('/v1/catalogs/products',{name:label,description:label,type:'SERVICE',category:'SOFTWARE'})
  const plan = await request('/v1/billing/plans',{product_id:product.id,name:label,description:`${label} (${billingInterval})`,billing_cycles:[{frequency:{interval_unit:billingInterval==='monthly'?'MONTH':'YEAR',interval_count:1},tenure_type:'REGULAR',sequence:1,total_cycles:0,pricing_scheme:{fixed_price:{value:Number(amount).toFixed(2),currency_code:currency}}}],payment_preferences:{auto_bill_outstanding:true,setup_fee_failure_action:'CONTINUE',payment_failure_threshold:3}})
  if(!plan.id) throw new Error('PayPal did not return a subscription plan ID.')
  return String(plan.id)
}

async function getCheckoutProduct(userId: string, productId: string) {
  const {data, error} = await admin.from('products')
    .select('id,name,price,currency,billing_type,active')
    .eq('id', productId).eq('user_id', userId).maybeSingle()
  if (error) throw error
  if (!data || !data.active) throw new Error('Choose an active product that belongs to your account.')
  return data
}

function isValidAmount(value: number) {
  return Number.isFinite(value) && value > 0 && value <= 1000000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    const body = await req.json()
    if(body.action==='create-payment-link') {
    const supplied = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i,'')
      if(!supplied.startsWith('sk_yenda_') && !supplied.startsWith('sk_test_') && !supplied.startsWith('sk_live_')) return json({error:'A valid secret API key is required.'},401)
      const {data:key,error:keyError} = await admin.from('api_keys').select('id,user_id,app_id,environment').eq('key_type','secret').eq('key_hash',await sha256(supplied)).is('revoked_at',null).maybeSingle()
      if(keyError) throw keyError
      if(!key) return json({error:'This API key is invalid or revoked.'},401)
      const productId = String(body.product_id || '') || null
      const product = productId ? await getCheckoutProduct(key.user_id, productId) : null
      const label = String(product?.name || body.label || 'App checkout').trim().slice(0,120)
      const amountMode = product ? 'fixed' : body.amount_mode === 'customer' ? 'customer' : 'fixed'
      const amount = amountMode === 'customer' ? null : Number(product?.price ?? body.amount)
      const currency = String(product?.currency || body.currency || 'USD')
      if((amountMode === 'fixed' && !isValidAmount(Number(amount)))||!['USD','EUR','GBP','MWK'].includes(currency)) return json({error:'Invalid amount or currency. Use no more than two decimal places.'},400)
      const requestedEnvironment = body.environment
      if (requestedEnvironment !== undefined && !['test','live'].includes(requestedEnvironment)) return json({error:'Environment must be test or live.'},400)
      const environment = key.environment === 'both'
        ? (requestedEnvironment === 'live' ? 'live' : 'test')
        : key.environment
      if (key.environment !== 'both' && requestedEnvironment !== undefined && requestedEnvironment !== key.environment) return json({error:'This legacy API key only works in its issued environment. Replace it to use one key in both modes.'},409)
      const {data:providers,error:providerError} = await admin.from('provider_accounts').select('provider').eq('user_id',key.user_id).eq('environment',environment)
      if(providerError) throw providerError
      const {data:merchantProfile} = await admin.from('merchant_profiles').select('username').eq('user_id',key.user_id).maybeSingle()
      if(!merchantProfile?.username) return json({error:'Set your payment page username in Settings before creating links.'},409)
      const billingInterval = ['monthly','yearly'].includes(body.billing_interval) ? body.billing_interval as 'monthly'|'yearly' : null
      if (amountMode === 'customer' && billingInterval) return json({error:'Payer-entered amounts are available for one-time payments only.'},400)
      if(product?.billing_type==='one_time' && billingInterval) return json({error:'This product is set up for a one-time payment.'},400)
      if(product?.billing_type==='recurring' && !billingInterval) return json({error:'Choose a monthly or yearly interval for this recurring product.'},400)
      if(billingInterval && (currency==='MWK' || !providers?.some((row:any)=>row.provider==='paypal'))) return json({error:'Subscriptions currently require a connected PayPal account and USD, EUR, or GBP.'},409)
      const usable = (providers||[]).some((row:any)=>row.provider==='paychangu'&&['USD','MWK'].includes(currency) || row.provider==='paypal'&&['USD','EUR','GBP'].includes(currency))
      if(!usable) {
        const guidance = currency === 'MWK'
          ? 'PayPal does not accept MWK; connect PayChangu to accept MWK payments.'
          : 'PayChangu accepts MWK or USD, while PayPal accepts USD, EUR, or GBP.'
        return json({error:`No connected ${environment==='test'?'Sandbox':'Live'} provider accepts ${currency}. ${guidance}`},409)
      }
      const providerPlanId = billingInterval ? await createPaypalPlan(key.user_id,environment,label,Number(amount),currency,billingInterval) : null
      const {data:link,error} = await admin.from('payment_links').insert({user_id:key.user_id,product_id:productId,label,amount_mode:amountMode,amount,currency,environment,status:'active',billing_interval:billingInterval,provider_plan_id:providerPlanId}).select('id,slug,label,amount_mode,amount,currency,environment,billing_interval').single()
      if(error) throw error
      await admin.from('api_keys').update({last_used_at:new Date().toISOString()}).eq('id',key.id)
      const checkoutUrl = `https://yendapay.afrisoft.space/${encodeURIComponent(merchantProfile.username)}/${encodeURIComponent(link.slug)}`
      return json({id:link.id,label:link.label,amount_mode:link.amount_mode,amount:link.amount,currency:link.currency,environment,checkout_url:checkoutUrl},201)
    }
    const user = await signedInUser(req)
    if (!user) return json({ error: 'Sign in again to continue' }, 401)
    if (body.action === 'refund-payment' || body.action === 'sync-payment-refund') {
      const refundId = String(body.refund_id || '')
      let refund:any = null
      let paymentId = String(body.payment_id || '')
      if (body.action === 'sync-payment-refund') {
        if (!refundId) return json({error:'Choose a refund to check.'},400)
        const {data,error} = await admin.from('payment_refunds').select('id,payment_id,amount,currency,status,provider_refund_id').eq('id',refundId).eq('user_id',user.id).maybeSingle()
        if (error) throw error
        if (!data) return json({error:'Refund not found.'},404)
        refund = data
        paymentId = data.payment_id
        if (refund.status === 'completed' || refund.status === 'failed') return json({refund})
      }
      const {data:payment,error:paymentError} = await admin.from('payments')
        .select('payment_id,provider,provider_capture_id,environment,status,amount,currency,refunded_amount')
        .eq('payment_id',paymentId).eq('user_id',user.id).maybeSingle()
      if (paymentError) throw paymentError
      if (!payment) return json({error:'Payment not found.'},404)
      if (payment.provider !== 'paypal' || payment.status !== 'succeeded' || !payment.provider_capture_id || !['test','live'].includes(payment.environment)) return json({error:'Only completed PayPal payments with a capture ID can be refunded online. For PayChangu, issue refunds in the PayChangu dashboard.'},409)
      const account = await paypalAccount(user.id,payment.environment)
      const {base,token} = await paypalToken(account.client_id,account.clientSecret,payment.environment)
      if (!refund) {
        const amount = Number(body.amount)
        if (!Number.isFinite(amount) || amount <= 0 || amount > Number(payment.amount) || Math.abs(amount*100-Math.round(amount*100)) > 1e-7) return json({error:'Enter a refund amount within the remaining balance, to two decimal places.'},400)
        const {data:id,error:reserveError} = await admin.rpc('yenda_reserve_payment_refund',{p_user_id:user.id,p_payment_id:paymentId,p_amount:amount,p_reason:String(body.reason||'').slice(0,255)})
        if (reserveError) throw reserveError
        refund = {id,payment_id:paymentId,amount,currency:payment.currency,status:'pending',provider_refund_id:null}
      }
      let result:any
      if (refund.provider_refund_id) {
        result = await paypalRequest(base,token,`/v2/payments/refunds/${encodeURIComponent(refund.provider_refund_id)}`,'GET')
      } else {
        const response = await fetch(`${base}/v2/payments/captures/${encodeURIComponent(payment.provider_capture_id)}/refund`,{
          method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','PayPal-Request-Id':`yenda-refund-${refund.id}`},
          body:JSON.stringify({amount:{value:Number(refund.amount).toFixed(2),currency_code:refund.currency}})
        })
        result = await response.json().catch(()=>({}))
        if (!response.ok) {
          // On a timeout-like response, keep the reservation pending and reuse the same idempotency key on retry.
          if (response.status < 500 && response.status !== 429) await admin.rpc('yenda_settle_payment_refund',{p_refund_id:refund.id,p_provider_refund_id:'',p_status:'failed',p_failure_reason:String(result.message||`PayPal returned ${response.status}`).slice(0,500)})
          throw new Error(result.message || `PayPal refund status is uncertain (HTTP ${response.status}); check its status before retrying.`)
        }
      }
      const providerStatus = String(result.status||'').toUpperCase()
      const status = providerStatus === 'COMPLETED' ? 'completed' : ['FAILED','CANCELLED'].includes(providerStatus) ? 'failed' : 'pending'
      const {error:settleError} = await admin.rpc('yenda_settle_payment_refund',{p_refund_id:refund.id,p_provider_refund_id:String(result.id||refund.provider_refund_id||''),p_status:status,p_failure_reason:status==='failed'?'PayPal declined the refund.':null})
      if (settleError) throw settleError
      if(status==='completed'||status==='failed') await emitMerchantEvent(user.id,status==='completed'?'refund.completed':'refund.failed',{refund_id:refund.id,payment_id:paymentId,provider_refund_id:result.id||refund.provider_refund_id,amount:refund.amount,currency:refund.currency})
      return json({refund:{...refund,provider_refund_id:result.id||refund.provider_refund_id,status},message:status==='completed'?'Refund completed by PayPal.':status==='pending'?'PayPal accepted the refund request; its status is still pending.':'PayPal marked the refund as failed.'})
    }
    if (body.action === 'sync-payment-issues') {
      const environment = body.environment === 'live' ? 'live' : 'test'
      const account = await paypalAccount(user.id,environment)
      const {base,token} = await paypalToken(account.client_id,account.clientSecret,environment)
      let nextQuery = '?page_size=50'
      let synced = 0
      for (let page = 0; page < 5; page++) {
        const batch = await paypalRequest(base,token,`/v1/customer/disputes${nextQuery}`,'GET')
        for (const item of batch.items || []) {
          const disputeId = String(item.dispute_id || '')
          if (!disputeId) continue
          const needsResponse = ['OPEN','WAITING_FOR_SELLER_RESPONSE','UNDER_REVIEW'].includes(String(item.status || '').toUpperCase())
          const detail = needsResponse ? await paypalRequest(base,token,`/v1/customer/disputes/${encodeURIComponent(disputeId)}`,'GET') : item
          const disputed = detail.disputed_transactions?.[0] || {}
          const providerPaymentId = String(disputed.seller_transaction_id || '')
          const {data:payment} = providerPaymentId ? await admin.from('payments').select('payment_id').eq('user_id',user.id).eq('provider','paypal').eq('environment',environment).eq('provider_capture_id',providerPaymentId).maybeSingle() : {data:null}
          const stage = String(detail.dispute_life_cycle_stage || item.dispute_life_cycle_stage || '')
          const issueType = ['CHARGEBACK','PRE_ARBITRATION','ARBITRATION'].includes(stage) ? 'chargeback' : 'dispute'
          const disputeAmount = detail.dispute_amount || item.dispute_amount || {}
          const {error} = await admin.from('payment_issues').upsert({
            user_id:user.id,provider:'paypal',environment,issue_type:issueType,provider_case_id:disputeId,
            provider_payment_id:providerPaymentId || null,payment_id:payment?.payment_id || null,status:String(detail.status || item.status || 'OPEN').toLowerCase(),
            lifecycle_stage:stage || null,reason:String(detail.reason || item.reason || '').slice(0,200),amount:Number(disputeAmount.value || 0) || null,
            currency:disputeAmount.currency_code || null,response_due_at:detail.seller_response_due_date || null,
            provider_updated_at:detail.update_time || item.update_time || null,updated_at:new Date().toISOString()
          },{onConflict:'provider,environment,provider_case_id'})
          if(error) throw error
          synced++
        }
        const nextHref = batch.links?.find((link:any)=>link.rel==='next')?.href
        if (!nextHref || !batch.items?.length) break
        const nextUrl = new URL(nextHref,base)
        if (nextUrl.origin !== new URL(base).origin || !nextUrl.search) throw new Error('PayPal returned an invalid dispute pagination link.')
        nextQuery = nextUrl.search
      }
      return json({synced,environment,provider:'paypal',note:'PayPal disputes are synchronized. A CHARGEBACK lifecycle stage is classified as a chargeback; respond to cases in PayPal Resolution Center.'})
    }
    if (body.action === 'provider-status') {
      const {data,error} = await admin.from('provider_accounts').select('provider,environment,webhook_id,connected_at').eq('user_id',user.id)
      if (error) throw error
      return json({ providers: data || [], live_enabled: (data || []).some((item:any)=>item.environment==='live') })
    }

    if (body.action === 'create-app') {
      const name = String(body.name || '').trim().slice(0, 120)
      const platform = String(body.platform_type || '')
      const allowed = ['website','android','ios','react_native','desktop','api','other']
      if (!name || !allowed.includes(platform)) return json({ error: 'Enter an app name and a supported platform.' }, 400)
      const { data: app, error } = await admin.from('developer_apps').insert({ user_id: user.id, name, platform_type: platform, description: String(body.description || '').slice(0,500) }).select('id,name,platform_type,created_at').single()
      if (error) throw error
      const pair = await issueKeyPair(user.id, app.id)
      const test = pair
      const live = pair
      return json({ app, test, live }, 201)
    }

    if (body.action === 'create-account-keys') {
      let {data:app,error:appError} = await admin.from('developer_apps').select('id,name,platform_type,created_at').eq('user_id',user.id).eq('name','Yenda Pay Account API').eq('platform_type','api').limit(1).maybeSingle()
      if(appError) throw appError
      if(!app) {
        const {data:created,error:createError} = await admin.from('developer_apps').insert({user_id:user.id,name:'Yenda Pay Account API',platform_type:'api',description:'Default API credentials for this Yenda Pay merchant account.'}).select('id,name,platform_type,created_at').single()
        if(createError?.code === '23505') {
          const {data:existing,error:lookupError} = await admin.from('developer_apps').select('id,name,platform_type,created_at').eq('user_id',user.id).eq('name','Yenda Pay Account API').eq('platform_type','api').limit(1).maybeSingle()
          if(lookupError) throw lookupError
          app = existing
        } else if(createError) throw createError
        else app = created
      }
      if(!app) throw new Error('Could not create account API credentials.')
      const {data:activeKeys,error:keyError} = await admin.from('api_keys').select('id').eq('user_id',user.id).eq('app_id',app.id).is('revoked_at',null).limit(1)
      if(keyError) throw keyError
      if(activeKeys?.length) return json({error:'Account API keys already exist. Replace them from the Developers page.',app_id:app.id},409)
      const pair = await issueKeyPair(user.id,app.id)
      const test = pair
      const live = pair
      return json({app,test,live},201)
    }

    if (body.action === 'rotate-api-keys') {
      const appId = String(body.app_id || '')
      if (!appId) return json({error:'Choose an app.'},400)
      const {data:app,error:appError} = await admin.from('developer_apps').select('id').eq('id',appId).eq('user_id',user.id).maybeSingle()
      if(appError) throw appError
      if(!app) return json({error:'App not found.'},404)
      return json(await issueKeyPair(user.id, appId),201)
    }

    if (body.action === 'delete-api-keys') {
      const appId = String(body.app_id || '')
      if (!appId) return json({error:'Choose an app.'},400)
      const {data:app,error:appError} = await admin.from('developer_apps').select('id').eq('id',appId).eq('user_id',user.id).maybeSingle()
      if(appError) throw appError
      if(!app) return json({error:'App not found.'},404)
      const {error} = await admin.from('api_keys').update({revoked_at:new Date().toISOString()}).eq('user_id',user.id).eq('app_id',appId).is('revoked_at',null)
      if(error) throw error
      return json({deleted:true})
    }

    if (body.action === 'save-merchant-profile') {
      const username = String(body.username || '').trim().toLowerCase()
      const businessName = String(body.business_name || '').trim().slice(0,120)
      if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(username)) return json({error:'Username must be 3–30 characters, lowercase letters, numbers, or hyphens.'},400)
      if (new Set(['settings','developers','overview','payments','customers','products','payment-links','subscriptions','invoices','connectors','help','auth','api','www','assets','images','fonts','terms','privacy','pricing','login','signup','admin','favicon','robots','sitemap']).has(username)) return json({error:'That username is reserved for an app route.'},400)
      const {data,error} = await admin.from('merchant_profiles').upsert({user_id:user.id,username,business_name:businessName || username},{onConflict:'user_id'}).select('username,business_name').single()
      if(error?.code === '23505') return json({error:'That payment page username is already taken.'},409)
      if(error) throw error
      return json({profile:data})
    }

    if (body.action === 'create-checkout-link') {
      const productId = String(body.product_id || '') || null
      const product = productId ? await getCheckoutProduct(user.id, productId) : null
      const label = String(product?.name || body.label || 'Dashboard test payment').trim().slice(0,120)
      const amountMode = product ? 'fixed' : body.amount_mode === 'customer' ? 'customer' : 'fixed'
      const amount = amountMode === 'customer' ? null : Number(product?.price ?? body.amount)
      const currency = String(product?.currency || body.currency || 'USD')
      const environment = body.environment === 'live' ? 'live' : 'test'
      if ((amountMode === 'fixed' && !isValidAmount(Number(amount))) || !['USD','EUR','GBP','MWK'].includes(currency)) return json({ error: 'Invalid amount or currency. Use no more than two decimal places.' }, 400)
      const {data:merchantProfile} = await admin.from('merchant_profiles').select('username').eq('user_id',user.id).maybeSingle()
      const {data:available,error:availableError}=await admin.from('provider_accounts').select('provider').eq('user_id',user.id).eq('environment',environment).limit(1)
      if(availableError) throw availableError
      const setupNeeded: string[] = []
      if(!merchantProfile?.username) setupNeeded.push('set your payment page username in Settings')
      if(!available?.length) setupNeeded.push(`connect a ${environment==='test'?'Sandbox':'Live'} provider in Connectors`)
      if(setupNeeded.length) return json({error:`Before creating a payable link, ${setupNeeded.join(' and ')}.`},409)
      const billingInterval = ['monthly','yearly'].includes(body.billing_interval) ? body.billing_interval : null
      if (amountMode === 'customer' && billingInterval) return json({error:'Payer-entered amounts are available for one-time payments only.'},400)
      if(product?.billing_type==='one_time' && billingInterval) return json({error:'This product is set up for a one-time payment.'},400)
      if(product?.billing_type==='recurring' && !billingInterval) return json({error:'Choose a monthly or yearly interval for this recurring product.'},400)
      if(billingInterval && (currency === 'MWK' || !available.some((row:any)=>row.provider==='paypal'))) return json({error:'Subscriptions currently require a connected PayPal account and USD, EUR, or GBP. Mobile-money subscription billing is unavailable until the provider supports it.'},409)
      const usable = available.some((row:any)=>row.provider==='paychangu'&&['MWK','USD'].includes(currency) || row.provider==='paypal'&&['USD','EUR','GBP'].includes(currency))
      if(!usable) return json({error:`No connected ${environment==='test'?'Sandbox':'Live'} provider accepts ${currency}.`},409)
      if(amountMode === 'fixed' && !billingInterval && available.some((row:any)=>row.provider==='paychangu') && ['MWK','USD'].includes(currency) && !Number.isInteger(Number(amount))) return json({error:'PayChangu checkout requires whole-number amounts.'},400)
      const paypalPlanId = billingInterval ? await createPaypalPlan(user.id,environment,label,Number(amount),currency,billingInterval) : null
      const { data: link, error } = await admin.from('payment_links').insert({ user_id:user.id, product_id:productId, label, amount_mode:amountMode, amount, currency, environment, status:'active', billing_interval:billingInterval, provider_plan_id:paypalPlanId }).select('id,slug,amount_mode,amount,currency,label,environment,billing_interval').single()
      if (error) throw error
      const checkout = `https://yendapay.afrisoft.space/${encodeURIComponent(merchantProfile.username)}/${encodeURIComponent(link.slug)}`
      return json({ link, checkout_url: checkout }, 201)
    }

    if (body.action === 'create-invoice') {
      const customerName=String(body.customer_name||'').trim()
      const customerEmail=String(body.customer_email||'').trim().toLowerCase()
      const description=String(body.description||'').trim()
      const amount=Number(body.amount)
      const currency=String(body.currency||'USD')
      const environment=body.environment==='live'?'live':'test'
      const dueDate=String(body.due_date||'')
      const dueDateTimestamp=Date.parse(`${dueDate}T00:00:00Z`)
      if(customerName.length<1||customerName.length>120||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)||customerEmail.length>254||description.length<1||description.length>160||!isValidAmount(amount)||!['USD','EUR','GBP','MWK'].includes(currency)||!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)||!Number.isFinite(dueDateTimestamp)||new Date(dueDateTimestamp).toISOString().slice(0,10)!==dueDate) return json({error:'Check the invoice details, amount, currency, and due date.'},400)
      const {data:merchantProfile,error:profileError}=await admin.from('merchant_profiles').select('username').eq('user_id',user.id).maybeSingle()
      if(profileError) throw profileError
      if(!merchantProfile?.username) return json({error:'Set your payment page username in Settings before issuing invoices.'},409)
      const {data:providers,error:providerError}=await admin.from('provider_accounts').select('provider').eq('user_id',user.id).eq('environment',environment)
      if(providerError) throw providerError
      const usable=(providers||[]).some((row:any)=>row.provider==='paychangu'&&['MWK','USD'].includes(currency)||row.provider==='paypal'&&['USD','EUR','GBP'].includes(currency))
      if(!usable) return json({error:`No connected ${environment==='test'?'Sandbox':'Live'} provider accepts ${currency}.`},409)
      if(Number.isInteger(amount)===false&&(providers||[]).some((row:any)=>row.provider==='paychangu'&&['MWK','USD'].includes(currency))&&!((providers||[]).some((row:any)=>row.provider==='paypal'&&['USD','EUR','GBP'].includes(currency)))) return json({error:'This amount must be a whole number for the connected PayChangu provider.'},400)
      const {data:invoice,error:invoiceError}=await admin.from('invoices').insert({user_id:user.id,customer_name:customerName,customer_email:customerEmail,description,amount,currency,status:'due',due_date:dueDate}).select('id').single()
      if(invoiceError) throw invoiceError
      const {data:link,error:linkError}=await admin.from('payment_links').insert({user_id:user.id,label:description.slice(0,120),amount_mode:'fixed',amount,currency,environment,status:'active',invoice_id:invoice.id}).select('id,slug').single()
      if(linkError) { await admin.from('invoices').delete().eq('id',invoice.id).eq('user_id',user.id); throw linkError }
      const paymentUrl=`https://yendapay.afrisoft.space/${encodeURIComponent(merchantProfile.username)}/${encodeURIComponent(link.slug)}`
      await emitMerchantEvent(user.id,'invoice.created',{invoice_id:invoice.id,customer_email:customerEmail,amount,currency,due_date:dueDate,checkout_url:paymentUrl})
      return json({invoice:{id:invoice.id,payment_link_id:link.id,payment_url:paymentUrl}},201)
    }

    if (body.action === 'update-payment-link') {
      const id = String(body.id || '')
      const status = body.status === 'inactive' ? 'inactive' : body.status === 'active' ? 'active' : ''
      if (!id || !status) return json({error:'Invalid link update.'},400)
      const {data,error} = await admin.from('payment_links').update({status}).eq('id',id).eq('user_id',user.id).select('id,status').maybeSingle()
      if (error) throw error
      if (!data) return json({error:'Payment link not found.'},404)
      return json({link:data})
    }

    if (body.action === 'cancel-subscription') {
      const subscriptionId = String(body.subscription_id || '')
      if (!subscriptionId) return json({error:'Choose a subscription to cancel.'},400)
      const {data:subscription,error:subscriptionError} = await admin.from('subscriptions')
        .select('id,provider,provider_subscription_id,environment,status')
        .eq('id',subscriptionId).eq('user_id',user.id).maybeSingle()
      if (subscriptionError) throw subscriptionError
      if (!subscription || subscription.provider !== 'paypal' || !subscription.provider_subscription_id || !['test','live'].includes(subscription.environment)) return json({error:'This subscription cannot be cancelled through the connected provider.'},409)
      if (!['active','past_due'].includes(subscription.status)) return json({error:'Only active or past-due subscriptions can be cancelled.'},409)
      const account = await paypalAccount(user.id,subscription.environment)
      const {base,token} = await paypalToken(account.client_id,account.clientSecret,subscription.environment)
      const response = await fetch(`${base}/v1/billing/subscriptions/${encodeURIComponent(subscription.provider_subscription_id)}/cancel`,{
        method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({reason:'Cancelled by the merchant in Yenda Pay.'})
      })
      if (!response.ok) {
        const result = await response.json().catch(()=>({}))
        throw new Error(result.message || `PayPal could not cancel this subscription (HTTP ${response.status}).`)
      }
      const {data:updated,error:updateError} = await admin.from('subscriptions').update({status:'canceled'}).eq('id',subscription.id).eq('user_id',user.id).select('id,status').single()
      if (updateError) throw updateError
      await emitMerchantEvent(user.id,'subscription.canceled',{subscription_id:subscription.provider_subscription_id,environment:subscription.environment})
      return json({subscription:updated})
    }

    if (body.action === 'connect-paypal') {
      const environment = body.environment === 'live' ? 'live' : 'test'
      const clientId = String(body.client_id || '').trim()
      const clientSecret = String(body.client_secret || '').trim()
      let webhookId = String(body.webhook_id || '').trim() || null
      if (clientId.length < 10 || clientSecret.length < 10) return json({ error: 'Enter the PayPal app Client ID and Secret.' }, 400)
      const {base,token} = await paypalToken(clientId, clientSecret, environment)
      const apiSite = (Deno.env.get('YENDA_API_URL') || projectUrl).replace(/\/$/,'')
      const webhookUrl = `${apiSite}/functions/v1/checkout?action=paypal-webhook`
      const requiredWebhookEvents = [
        'PAYMENT.CAPTURE.COMPLETED','PAYMENT.CAPTURE.DENIED','PAYMENT.CAPTURE.REVERSED',
        'CUSTOMER.DISPUTE.CREATED','CUSTOMER.DISPUTE.UPDATED','CUSTOMER.DISPUTE.RESOLVED',
        'BILLING.SUBSCRIPTION.ACTIVATED','BILLING.SUBSCRIPTION.CANCELLED','BILLING.SUBSCRIPTION.SUSPENDED',
        'BILLING.SUBSCRIPTION.PAYMENT.FAILED','PAYMENT.SALE.COMPLETED',
      ].map((name)=>({name}))
      if (!webhookId) {
        const existing = await paypalRequest(base,token,'/v1/notifications/webhooks','GET')
        const match = (existing.webhooks || []).find((webhook:any)=>webhook.url === webhookUrl)
        if (match?.id) webhookId = String(match.id)
        else {
          const created = await paypalRequest(base,token,'/v1/notifications/webhooks','POST',{
            url:webhookUrl,
            event_types:requiredWebhookEvents,
          })
          webhookId = String(created.id || '') || null
        }
      }
      if (!webhookId) throw new Error('PayPal did not return a webhook ID. Check the app permissions and try again.')
      const existingWebhook = await paypalRequest(base,token,`/v1/notifications/webhooks/${encodeURIComponent(webhookId)}`,'GET')
      if (existingWebhook.url !== webhookUrl) return json({error:'The supplied PayPal webhook ID belongs to a different callback URL.'},400)
      const currentEvents = new Set((existingWebhook.event_types || []).map((event:any)=>event.name))
      if (requiredWebhookEvents.some((event)=>!currentEvents.has(event.name))) {
        await paypalRequest(base,token,`/v1/notifications/webhooks/${encodeURIComponent(webhookId)}`,'PATCH',[{op:'replace',path:'/event_types',value:requiredWebhookEvents}])
      }
      const {data:existingAccount,error:existingError} = await admin.from('provider_accounts').select('client_secret_vault_id').eq('user_id',user.id).eq('provider','paypal').eq('environment',environment).maybeSingle()
      if (existingError) throw existingError
      const vaultId = await saveProviderSecret(clientSecret, `yenda-pay-paypal-${user.id}-${environment}`, existingAccount?.client_secret_vault_id)
      const { error } = await admin.from('provider_accounts').upsert({ user_id:user.id, provider:'paypal', environment, client_id:clientId, client_secret_vault_id:vaultId, webhook_id:webhookId }, { onConflict:'user_id,provider,environment' })
      if (error) throw error
      return json({ connected:true, provider:'paypal', environment, webhook_configured:true, webhook_url:webhookUrl })
    }

    if (body.action === 'connect-paychangu') {
      const environment = body.environment === 'live' ? 'live' : 'test'
      const apiKey = String(body.api_key || '').trim()
      const webhookSecret = String(body.webhook_secret || '').trim()
      if (apiKey.length < 12) return json({error:'Enter the PayChangu secret API key for this mode.'},400)
      if (webhookSecret.length < 8) return json({error:'Enter the PayChangu webhook verification secret so provider callbacks can be authenticated.'},400)
      const probe = await fetch('https://api.paychangu.com/wallet-balance?currency=MWK',{headers:{Authorization:`Bearer ${apiKey}`,Accept:'application/json'}})
      const probeBody = await probe.json().catch(()=>({}))
      if (probe.status === 401 || probe.status === 403 || !probe.ok || probeBody.status !== 'success') return json({error:'PayChangu rejected this key. Check that it is an active secret API key.'},400)
      const reportedMode = String(probeBody.data?.environment || '').toLowerCase()
      const expectedModes = environment === 'test' ? ['test','sandbox'] : ['live','production']
      if (!expectedModes.includes(reportedMode)) return json({error:`This PayChangu key is in ${reportedMode || 'an unknown'} mode. Select ${environment === 'test' ? 'Sandbox / Test' : 'Live'} to match the key.`},400)
      const {data:existingAccount,error:existingError} = await admin.from('provider_accounts').select('client_secret_vault_id,webhook_secret_vault_id').eq('user_id',user.id).eq('provider','paychangu').eq('environment',environment).maybeSingle()
      if (existingError) throw existingError
      const apiSecretId = await saveProviderSecret(apiKey,`yenda-pay-paychangu-${user.id}-${environment}`,existingAccount?.client_secret_vault_id)
      const webhookSecretId = webhookSecret ? await saveProviderSecret(webhookSecret,`yenda-pay-paychangu-webhook-${user.id}-${environment}`,existingAccount?.webhook_secret_vault_id) : null
      const {error} = await admin.from('provider_accounts').upsert({user_id:user.id,provider:'paychangu',environment,client_id:null,client_secret_vault_id:apiSecretId,webhook_id:null,webhook_secret_vault_id:webhookSecretId},{onConflict:'user_id,provider,environment'})
      if(error) throw error
      return json({connected:true,provider:'paychangu',environment,webhook_configured:Boolean(webhookSecretId)})
    }

    if (body.action === 'create-webhook-endpoint') {
      const endpoint = String(body.url || '').trim()
      let parsed: URL
      try { parsed = new URL(endpoint) } catch { return json({ error:'Enter a valid HTTPS URL.' },400) }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hostname === 'localhost' || parsed.hostname.endsWith('.local')) return json({ error:'Webhook endpoints must use a public HTTPS URL.' },400)
      const signingSecret = apiSecret('whsec_')
      const vaultId = await vaultStore(signingSecret, `yenda-pay-webhook-${user.id}-${crypto.randomUUID()}`)
      const { data, error } = await admin.from('webhook_endpoints').insert({ user_id:user.id, url:endpoint, signing_secret_vault_id:vaultId }).select('id,url,enabled,created_at').single()
      if (error) throw error
      return json({ endpoint:data, signing_secret:signingSecret },201)
    }

    if (body.action === 'test-webhook-endpoint') {
      const endpointId = String(body.endpoint_id || '')
      if (!endpointId) return json({error:'Choose a webhook endpoint.'},400)
      const {data:endpoint,error:endpointError} = await admin.from('webhook_endpoints')
        .select('id,url,signing_secret_vault_id,enabled').eq('id',endpointId).eq('user_id',user.id).maybeSingle()
      if (endpointError) throw endpointError
      if (!endpoint || !endpoint.enabled) return json({error:'Enable this webhook endpoint before sending a test.'},409)
      const eventId = `evt_${crypto.randomUUID().replaceAll('-','')}`
      const eventType = 'webhook.test'
      const payload = JSON.stringify({id:eventId,type:eventType,created_at:new Date().toISOString(),data:{message:'This test confirms your endpoint can receive Yenda Pay events.'}})
      const {data:delivery,error:deliveryError} = await admin.from('webhook_deliveries')
        .insert({endpoint_id:endpoint.id,user_id:user.id,event_id:eventId,event_type:eventType,payload:JSON.parse(payload)})
        .select('id').single()
      if (deliveryError) throw deliveryError
      const timestamp = `${Math.floor(Date.now()/1000)}`
      const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(await vaultRead(endpoint.signing_secret_vault_id)),{name:'HMAC',hash:'SHA-256'},false,['sign'])
      const bytes = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${timestamp}.${payload}`))
      const signature = Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join('')
      let status:number|null = null
      let errorText:string|null = null
      try {
        const response = await fetch(endpoint.url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Yenda-Event':eventType,'X-Yenda-Signature':`t=${timestamp},v1=${signature}`},body:payload,signal:AbortSignal.timeout(8000)})
        status = response.status
        if (!response.ok) errorText = `HTTP ${response.status}`
      } catch(error) { errorText = String(error).slice(0,500) }
      const {error:updateError} = await admin.from('webhook_deliveries').update({attempt_count:1,last_status_code:status,last_error:errorText,delivered_at:errorText?null:new Date().toISOString(),next_attempt_at:new Date(Date.now()+60_000).toISOString()}).eq('id',delivery.id).eq('user_id',user.id)
      if (updateError) throw updateError
      return json({delivered:!errorText,status,error:errorText})
    }

    if (body.action === 'set-webhook-endpoint') {
      const endpointId = String(body.endpoint_id || '')
      if (!endpointId || typeof body.enabled !== 'boolean') return json({error:'Choose an endpoint and enabled state.'},400)
      const {data,error} = await admin.from('webhook_endpoints').update({enabled:body.enabled}).eq('id',endpointId).eq('user_id',user.id).select('id,enabled').maybeSingle()
      if (error) throw error
      if (!data) return json({error:'Webhook endpoint not found.'},404)
      return json({endpoint:data})
    }

    if (body.action === 'delete-webhook-endpoint') {
      const endpointId = String(body.endpoint_id || '')
      if (!endpointId) return json({error:'Choose a webhook endpoint.'},400)
      const {data,error} = await admin.from('webhook_endpoints').delete().eq('id',endpointId).eq('user_id',user.id).select('id').maybeSingle()
      if (error) throw error
      if (!data) return json({error:'Webhook endpoint not found.'},404)
      return json({deleted:true})
    }

    if (body.action === 'retry-webhook-deliveries') {
      const now = new Date()
      const {data:pending,error:pendingError} = await admin.from('webhook_deliveries').select('id,endpoint_id,event_type,payload,attempt_count').eq('user_id',user.id).is('delivered_at',null).lte('next_attempt_at',now.toISOString()).lt('attempt_count',8).order('created_at',{ascending:true}).limit(20)
      if(pendingError) throw pendingError
      let delivered = 0
      for(const item of pending || []) {
        const {data:endpoint} = await admin.from('webhook_endpoints').select('url,signing_secret_vault_id').eq('id',item.endpoint_id).eq('user_id',user.id).eq('enabled',true).maybeSingle()
        if(!endpoint) continue
        const payload = JSON.stringify(item.payload)
        const timestamp = `${Math.floor(Date.now()/1000)}`
        const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(await vaultRead(endpoint.signing_secret_vault_id)),{name:'HMAC',hash:'SHA-256'},false,['sign'])
        const signatureBytes = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${timestamp}.${payload}`))
        const signature = Array.from(new Uint8Array(signatureBytes),b=>b.toString(16).padStart(2,'0')).join('')
        let status:number|null = null
        let errorText:string|null = null
        try {
          const response = await fetch(endpoint.url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Yenda-Event':item.event_type,'X-Yenda-Signature':`t=${timestamp},v1=${signature}`},body:payload,signal:AbortSignal.timeout(8000)})
          status = response.status
          if(response.ok) delivered++
          else errorText = `HTTP ${response.status}`
        } catch(error) { errorText = String(error).slice(0,500) }
        const nextAttempt = new Date(Date.now()+Math.min(60_000*2**Math.max(0,item.attempt_count),24*60*60*1000)).toISOString()
        const {error:updateError} = await admin.from('webhook_deliveries').update({attempt_count:item.attempt_count+1,last_status_code:status,last_error:errorText,delivered_at:errorText?null:new Date().toISOString(),next_attempt_at:nextAttempt}).eq('id',item.id).eq('user_id',user.id)
        if(updateError) throw updateError
      }
      return json({attempted:pending?.length||0,delivered})
    }

    return json({ error:'Unknown action.' },400)
  } catch (error) {
    console.error('merchant-api:', error)
    return json({ error: error instanceof Error ? error.message : 'Request failed.' },500)
  }
})
