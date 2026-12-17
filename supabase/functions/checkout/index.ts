import { admin, corsHeaders, json, paypalAccount, paypalToken, projectUrl, providerAccount, vaultRead } from '../_shared/platform.ts'
import { emitMerchantEvent } from '../_shared/merchant-webhooks.ts'

function html(title: string, message: string) {
  const safeTitle = title.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle} · Yenda Pay</title><style>*{box-sizing:border-box}body{font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:radial-gradient(circle at 50% 0,#e8efff 0,transparent 35%),#f5f7fb;color:#182335;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}.card{background:#fff;border:1px solid #e3e8ef;border-radius:18px;padding:28px;max-width:470px;width:100%;box-shadow:0 20px 60px #14233a12}.brand{display:flex;align-items:center;gap:10px;margin-bottom:25px;color:#182335;font-weight:800}.brand-mark{display:grid;place-items:center;width:35px;height:35px;border-radius:10px;background:#5363e9;color:#fff;font-size:18px}.brand-copy{display:grid;line-height:1.15}.brand-copy small{margin-top:4px;color:#778197;font-size:9px;letter-spacing:1.1px}.secure{margin-left:auto;color:#16865f;font-size:11px;font-weight:700}.secure::before{content:"✓";display:inline-grid;place-items:center;width:18px;height:18px;margin-right:5px;border-radius:50%;background:#eaf7f0}h1{font-size:23px;line-height:1.25;margin:0 0 9px;color:#182335}p{color:#64748b;line-height:1.6;margin:8px 0 18px}a,button{display:inline-block;border:0;border-radius:9px;background:#102b49;color:white;padding:13px 18px;font:700 14px system-ui,sans-serif;text-decoration:none;cursor:pointer}button{width:100%;margin-top:7px}button:hover,a:hover{background:#1b4268}section{display:grid;gap:10px;margin-top:18px}.merchant-link{display:flex;align-items:center;justify-content:space-between;gap:12px;color:#182335;background:#f8fafc;border:1px solid #e3e8ef}.merchant-link:hover{background:#eff3ff}.merchant-link span{display:grid;gap:5px}.merchant-link small{color:#64748b;font-weight:400}label{display:grid;gap:7px;margin:16px 0;color:#36445a;font-size:12px;font-weight:650}input,select{height:44px;width:100%;border:1px solid #cbd5e1;border-radius:8px;padding:0 11px;background:#fff;color:#182335;font:inherit}input:focus,select:focus{outline:3px solid #5363e933;border-color:#5363e9}.price{font-size:28px;font-weight:800;color:#11243a;letter-spacing:-.4px;margin:9px 0 4px}.hint{font-size:11px;margin:15px 0 0}.mode{display:inline-block;padding:4px 8px;background:#eef2ff;border-radius:20px;color:#4352d6;font-size:10px;font-weight:750}.divider{height:1px;background:#edf0f5;margin:20px 0}.pay-intro{margin-bottom:15px}@media(max-width:520px){body{padding:14px}.card{padding:23px 19px;border-radius:15px}}</style><main class="card"><header class="brand"><span class="brand-mark">Y</span><span class="brand-copy">Yenda Pay<small>SECURE CHECKOUT</small></span><span class="secure">Encrypted</span></header>${message}</main></html>`, { headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"} })
}

async function paypalRequest(base: string, token: string, path: string, method: string, body?: unknown, extraHeaders: Record<string,string> = {}) {
  const response = await fetch(`${base}${path}`, { method, headers:{Authorization:`Bearer ${token}`, 'Content-Type':'application/json', ...extraHeaders}, ...(body ? {body:JSON.stringify(body)} : {}) })
  const data = await response.json().catch(()=>({}))
  if (!response.ok) throw new Error(data.message || data.error_description || `PayPal API returned ${response.status}`)
  return data
}

async function completeSession(sessionId: string, paypalOrderId: string, ownerId: string, environment: 'test'|'live') {
  const { data: session, error } = await admin.from('checkout_sessions').select('*').eq('id',sessionId).eq('user_id',ownerId).maybeSingle()
  if (error) throw error
  if (!session || session.provider_order_id !== paypalOrderId) throw new Error('Checkout session does not match this PayPal order.')
  if (session.status === 'completed') return session
  const account = await paypalAccount(ownerId, environment)
  const { base, token } = await paypalToken(account.client_id, account.clientSecret, environment)
  const existingOrder = await paypalRequest(base,token,`/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}`,'GET')
  const captured = existingOrder.status === 'COMPLETED' ? existingOrder : await paypalRequest(base,token,`/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`,'POST',{}, {'PayPal-Request-Id':`yenda-capture-${session.id}`})
  if (captured.status !== 'COMPLETED') throw new Error(`PayPal order is ${captured.status || 'not completed'}.`)
  const unit = captured.purchase_units?.[0]
  const capture = unit?.payments?.captures?.[0]
  const value = Number(capture?.amount?.value)
  if (!capture?.id || value !== Number(session.amount) || capture.amount.currency_code !== session.currency) throw new Error('Captured amount did not match the checkout session.')
  const paymentRow = {
    user_id:ownerId,
    customer_name:session.customer_name || 'PayPal customer',
    customer_email:session.customer_email || 'unknown@example.com',
    amount:value,
    currency:session.currency,
    payment_method:'PayPal',
    status:'succeeded',
    is_test:environment === 'test',
    environment,
    provider:'paypal',
    provider_order_id:paypalOrderId,
    provider_capture_id:capture.id,
  }
  const { data: existing } = await admin.from('payments').select('payment_id').eq('provider','paypal').eq('provider_capture_id',capture.id).maybeSingle()
  if (!existing) {
    const { error: paymentError } = await admin.from('payments').insert(paymentRow)
    if (paymentError && !String(paymentError.message).includes('duplicate key')) throw paymentError
  }
  const { data: updated, error: updateError } = await admin.from('checkout_sessions').update({status:'completed',customer_name:session.customer_name || null,updated_at:new Date().toISOString()}).eq('id',session.id).select().single()
  if (updateError) throw updateError
  const {data:paymentRecord,error:paymentLookupError}=await admin.from('payments').select('payment_id').eq('provider','paypal').eq('provider_capture_id',capture.id).maybeSingle()
  if(paymentLookupError) throw paymentLookupError
  if(session.payment_link_id) {
    const {data:linked,error:linkError}=await admin.from('payment_links').select('invoice_id').eq('id',session.payment_link_id).maybeSingle()
    if(linkError) throw linkError
    if(linked?.invoice_id) {
      const {data:invoice,error:invoiceError}=await admin.from('invoices').update({status:'paid',paid_at:new Date().toISOString(),payment_id:paymentRecord?.payment_id || null}).eq('id',linked.invoice_id).eq('user_id',ownerId).neq('status','paid').select('id,customer_email,amount,currency').maybeSingle()
      if(invoiceError) throw invoiceError
      if(invoice) {
        const {error:disableError}=await admin.from('payment_links').update({status:'inactive'}).eq('id',session.payment_link_id).eq('user_id',ownerId)
        if(disableError) throw disableError
        await emitMerchantEvent(ownerId,'invoice.paid',{invoice_id:invoice.id,payment_id:paymentRecord?.payment_id || null,customer_email:invoice.customer_email,amount:invoice.amount,currency:invoice.currency})
      }
    }
  }
  await emitMerchantEvent(ownerId,'payment.succeeded',{payment_id:paymentRecord?.payment_id || null,order_id:paypalOrderId,capture_id:capture.id,amount:value,currency:session.currency,environment})
  return updated
}

async function verifyPaychanguTransaction(session: any) {
  const account = await providerAccount(session.user_id,'paychangu',session.environment)
  const response = await fetch(`https://api.paychangu.com/verify-payment/${encodeURIComponent(session.provider_order_id)}`,{headers:{Authorization:`Bearer ${account.credential}`,Accept:'application/json'}})
  const result = await response.json().catch(()=>({}))
  const transaction = result.data || {}
  if (!response.ok || String(transaction.status).toLowerCase() !== 'success' || transaction.tx_ref !== session.provider_order_id || Number(transaction.amount) !== Number(session.amount) || transaction.currency !== session.currency) throw new Error('PayChangu could not verify this payment and its amount.')
  if (transaction.mode && !String(transaction.mode).toLowerCase().includes(session.environment === 'test' ? 'test' : 'live') && !(session.environment === 'test' && String(transaction.mode).toLowerCase().includes('sandbox'))) throw new Error('PayChangu returned a payment from the wrong environment.')
  const reference = String(transaction.reference || transaction.tx_ref)
  const {data:existing} = await admin.from('payments').select('payment_id').eq('provider','paychangu').eq('provider_capture_id',reference).maybeSingle()
  if (!existing) {
    const first = String(transaction.customer?.first_name || session.customer_name || 'Customer')
    const last = String(transaction.customer?.last_name || '')
    const email = String(transaction.customer?.email || session.customer_email || 'unknown@example.com')
    const {error} = await admin.from('payments').insert({user_id:session.user_id,customer_name:`${first} ${last}`.trim(),customer_email:email,amount:Number(transaction.amount),currency:session.currency,payment_method:'PayChangu',status:'succeeded',is_test:session.environment==='test',environment:session.environment,provider:'paychangu',provider_order_id:session.provider_order_id,provider_capture_id:reference})
    if(error && !String(error.message).includes('duplicate key')) throw error
  }
  await admin.from('checkout_sessions').update({status:'completed',updated_at:new Date().toISOString()}).eq('id',session.id)
  const {data:paymentRecord,error:paymentLookupError}=await admin.from('payments').select('payment_id').eq('provider','paychangu').eq('provider_capture_id',reference).maybeSingle()
  if(paymentLookupError) throw paymentLookupError
  if(session.payment_link_id) {
    const {data:linked,error:linkError}=await admin.from('payment_links').select('invoice_id').eq('id',session.payment_link_id).maybeSingle()
    if(linkError) throw linkError
    if(linked?.invoice_id) {
      const {data:invoice,error:invoiceError}=await admin.from('invoices').update({status:'paid',paid_at:new Date().toISOString(),payment_id:paymentRecord?.payment_id || null}).eq('id',linked.invoice_id).eq('user_id',session.user_id).neq('status','paid').select('id,customer_email,amount,currency').maybeSingle()
      if(invoiceError) throw invoiceError
      if(invoice) {
        const {error:disableError}=await admin.from('payment_links').update({status:'inactive'}).eq('id',session.payment_link_id).eq('user_id',session.user_id)
        if(disableError) throw disableError
        await emitMerchantEvent(session.user_id,'invoice.paid',{invoice_id:invoice.id,payment_id:paymentRecord?.payment_id || null,customer_email:invoice.customer_email,amount:invoice.amount,currency:invoice.currency})
      }
    }
  }
  await emitMerchantEvent(session.user_id,'payment.succeeded',{payment_id:paymentRecord?.payment_id || null,transaction_ref:session.provider_order_id,amount:transaction.amount,currency:session.currency,provider:'paychangu',environment:session.environment})
  return transaction
}

async function savePaypalSubscription(session: any, subscription: any) {
  const {data:link,error:linkError} = await admin.from('payment_links').select('label,billing_interval,provider_plan_id').eq('id',session.payment_link_id).maybeSingle()
  if(linkError) throw linkError
  if(!link || !link.billing_interval || subscription.plan_id !== link.provider_plan_id || subscription.status !== 'ACTIVE') throw new Error('PayPal subscription does not match this active subscription link.')
  const subscriber = subscription.subscriber || {}
  const personal = [subscriber.name?.given_name,subscriber.name?.surname].filter(Boolean).join(' ')
  const customerName = personal || session.customer_name || 'PayPal subscriber'
  const customerEmail = String(subscriber.email_address || session.customer_email || 'unknown@example.com').toLowerCase()
  const nextDate = new Date()
  if(link.billing_interval === 'monthly') nextDate.setMonth(nextDate.getMonth()+1)
  else nextDate.setFullYear(nextDate.getFullYear()+1)
  const row = {user_id:session.user_id,payment_link_id:session.payment_link_id,provider:'paypal',provider_subscription_id:subscription.id,environment:session.environment,customer_name:customerName,customer_email:customerEmail,product_name:link.label,amount:session.amount,currency:session.currency,billing_interval:link.billing_interval,status:'active',next_invoice_at:nextDate.toISOString().slice(0,10)}
  const {data:existing,error:lookupError} = await admin.from('subscriptions').select('id').eq('provider','paypal').eq('provider_subscription_id',subscription.id).maybeSingle()
  if(lookupError) throw lookupError
  if(existing) await admin.from('subscriptions').update(row).eq('id',existing.id)
  else {
    const {error:insertError} = await admin.from('subscriptions').insert(row)
    if(insertError) throw insertError
  }
  await admin.from('checkout_sessions').update({status:'completed',customer_name:customerName,customer_email:customerEmail,updated_at:new Date().toISOString()}).eq('id',session.id)
  await emitMerchantEvent(session.user_id,'subscription.activated',{subscription_id:subscription.id,customer_email:customerEmail,amount:session.amount,currency:session.currency,billing_interval:link.billing_interval,environment:session.environment})
}

async function verifyPaypalSubscription(session: any, subscriptionId: string) {
  if(session.provider_order_id !== subscriptionId) throw new Error('Subscription does not match the checkout session.')
  const account = await paypalAccount(session.user_id,session.environment)
  const {base,token} = await paypalToken(account.client_id,account.clientSecret,session.environment)
  const subscription = await paypalRequest(base,token,`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`,'GET')
  await savePaypalSubscription(session,subscription)
  return subscription
}

async function receivePaychanguWebhook(req: Request) {
  const raw = await req.text()
  if(raw.length>1024*1024) return json({error:'Payload too large'},413)
  const event = JSON.parse(raw)
  const txRef = String(event.tx_ref || event.data?.tx_ref || event.data?.reference || event.reference || '')
  if(!txRef) return json({error:'Missing transaction reference'},400)
  const {data:session,error} = await admin.from('checkout_sessions').select('*').eq('provider','paychangu').eq('provider_order_id',txRef).maybeSingle()
  if(error) throw error
  if(!session) return json({received:true})
  const account = await providerAccount(session.user_id,'paychangu',session.environment)
  if(!account.webhookSecret) return json({error:'Webhook signing key has not been configured'},400)
  const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(account.webhookSecret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(raw)))
  const expected = Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
  const supplied = req.headers.get('Signature') || req.headers.get('signature') || ''
  let mismatch = expected.length ^ supplied.length
  for(let i=0;i<Math.max(expected.length,supplied.length);i++) mismatch |= (expected.charCodeAt(i)||0)^(supplied.charCodeAt(i)||0)
  if(mismatch!==0) return json({error:'Webhook signature verification failed'},400)
  const eventId = String(event.id || `${event.event_type || 'payment'}:${txRef}`)
  const {error:insertError} = await admin.from('webhook_events').insert({provider:'paychangu',provider_event_id:eventId,event_type:String(event.event_type || 'payment'),payload:event})
  if(insertError && insertError.code!=='23505') throw insertError
  if(insertError?.code==='23505') {
    const {data:prior} = await admin.from('webhook_events').select('processed_at').eq('provider','paychangu').eq('provider_event_id',eventId).maybeSingle()
    if(prior?.processed_at) return json({received:true,duplicate:true})
  }
  if(['success','successful'].includes(String(event.status || event.data?.status || '').toLowerCase())) await verifyPaychanguTransaction(session)
  await admin.from('webhook_events').update({processed_at:new Date().toISOString()}).eq('provider','paychangu').eq('provider_event_id',eventId)
  return json({received:true,duplicate:false})
}

async function receivePaypalWebhook(req: Request) {
  const raw = await req.text()
  if (raw.length > 1024*1024) return json({error:'Payload too large'},413)
  const event = JSON.parse(raw)
  const {data:accounts,error} = await admin.from('provider_accounts').select('user_id,environment,client_id,client_secret_vault_id,webhook_id').eq('provider','paypal').not('webhook_id','is',null)
  if (error) throw error
  const h = req.headers
  let matched: any = null
  for (const account of accounts || []) {
    try {
      const secret = await vaultRead(account.client_secret_vault_id)
      const {base,token} = await paypalToken(account.client_id,secret,account.environment)
      const verified = await paypalRequest(base,token,'/v1/notifications/verify-webhook-signature','POST',{
        auth_algo:h.get('paypal-auth-algo'),cert_url:h.get('paypal-cert-url'),transmission_id:h.get('paypal-transmission-id'),transmission_sig:h.get('paypal-transmission-sig'),transmission_time:h.get('paypal-transmission-time'),webhook_id:account.webhook_id,webhook_event:event,
      })
      if (verified.verification_status === 'SUCCESS') { matched = account; break }
    } catch { /* Try the next account; do not accept an unverified event. */ }
  }
  if (!matched) return json({error:'Webhook signature verification failed'},400)
  const {error:insertError} = await admin.from('webhook_events').insert({provider:'paypal',provider_event_id:event.id,event_type:event.event_type,payload:event})
  if (insertError && insertError.code !== '23505') throw insertError
  if(insertError?.code==='23505') {
    const {data:prior} = await admin.from('webhook_events').select('processed_at').eq('provider','paypal').eq('provider_event_id',event.id).maybeSingle()
    if(prior?.processed_at) return json({received:true,duplicate:true})
  }
  const resource = event.resource || {}
  if (event.event_type === 'PAYMENT.CAPTURE.REVERSED') {
    const captureId = String(resource.id || '')
    if (captureId) {
      const {data:payment} = await admin.from('payments').select('payment_id').eq('user_id',matched.user_id).eq('provider','paypal').eq('environment',matched.environment).eq('provider_capture_id',captureId).maybeSingle()
      const {error} = await admin.from('payment_issues').upsert({
        user_id:matched.user_id,provider:'paypal',environment:matched.environment,issue_type:'reversal',provider_case_id:String(event.id),
        provider_payment_id:captureId,payment_id:payment?.payment_id || null,status:'reversed',
        reason:String(resource.reason_code || resource.status_details?.reason || 'Provider reversal').slice(0,200),
        amount:Number(resource.amount?.value || 0) || null,currency:resource.amount?.currency_code || null,
        provider_updated_at:resource.update_time || event.create_time || null,updated_at:new Date().toISOString()
      },{onConflict:'provider,environment,provider_case_id'})
      if(error) throw error
      await emitMerchantEvent(matched.user_id,'payment.reversed',{payment_id:payment?.payment_id || null,provider_capture_id:captureId,reason:String(resource.reason_code || resource.status_details?.reason || 'Provider reversal'),environment:matched.environment})
    }
  }
  if (['CUSTOMER.DISPUTE.CREATED','CUSTOMER.DISPUTE.UPDATED','CUSTOMER.DISPUTE.RESOLVED'].includes(event.event_type)) {
    const disputeId = String(resource.dispute_id || resource.id || '')
    if (disputeId) {
      const disputed = resource.disputed_transactions?.[0] || {}
      const captureId = String(disputed.seller_transaction_id || '')
      const {data:payment} = captureId ? await admin.from('payments').select('payment_id').eq('user_id',matched.user_id).eq('provider','paypal').eq('environment',matched.environment).eq('provider_capture_id',captureId).maybeSingle() : {data:null}
      const stage = String(resource.dispute_life_cycle_stage || '')
      const issueType = ['CHARGEBACK','PRE_ARBITRATION','ARBITRATION'].includes(stage) ? 'chargeback' : 'dispute'
      const {error} = await admin.from('payment_issues').upsert({
        user_id:matched.user_id,provider:'paypal',environment:matched.environment,issue_type:issueType,provider_case_id:disputeId,
        provider_payment_id:captureId || null,payment_id:payment?.payment_id || null,
        status:event.event_type==='CUSTOMER.DISPUTE.RESOLVED'?'resolved':String(resource.status || 'OPEN').toLowerCase(),
        lifecycle_stage:stage || null,reason:String(resource.reason || '').slice(0,200),
        amount:Number(disputed.dispute_amount?.value || 0) || null,currency:disputed.dispute_amount?.currency_code || null,
        response_due_at:resource.seller_response_due_date || null,provider_updated_at:resource.update_time || event.create_time || null,
        updated_at:new Date().toISOString()
      },{onConflict:'provider,environment,provider_case_id'})
      if(error) throw error
      await emitMerchantEvent(matched.user_id,'payment.dispute.updated',{payment_id:payment?.payment_id || null,provider_case_id:disputeId,issue_type:issueType,status:event.event_type==='CUSTOMER.DISPUTE.RESOLVED'?'resolved':String(resource.status || 'OPEN').toLowerCase(),lifecycle_stage:stage || null,response_due_at:resource.seller_response_due_date || null,environment:matched.environment})
    }
  }
  if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
    const orderId = resource.supplementary_data?.related_ids?.order_id || resource.custom_id
    const {data:session} = await admin.from('checkout_sessions').select('id,user_id,environment').eq('provider','paypal').eq('provider_order_id',orderId).maybeSingle()
    if (session) await completeSession(session.id,orderId,session.user_id,session.environment)
  }
  if (event.event_type === 'PAYMENT.CAPTURE.DENIED') {
    const orderId=resource.supplementary_data?.related_ids?.order_id || resource.custom_id
    const {data:session,error:sessionError}=await admin.from('checkout_sessions').select('id,user_id,environment,amount,currency,status').eq('provider','paypal').eq('provider_order_id',orderId).maybeSingle()
    if(sessionError) throw sessionError
    if(session && session.status!=='completed') {
      const {error:updateError}=await admin.from('checkout_sessions').update({status:'failed',updated_at:new Date().toISOString()}).eq('id',session.id)
      if(updateError) throw updateError
      await emitMerchantEvent(session.user_id,'payment.failed',{checkout_session_id:session.id,amount:session.amount,currency:session.currency,provider:'paypal',environment:session.environment})
    }
  }
  if (event.event_type === 'BILLING.SUBSCRIPTION.ACTIVATED') {
    const {data:session} = await admin.from('checkout_sessions').select('*').eq('provider','paypal').eq('provider_order_id',resource.id).maybeSingle()
    if(session) await verifyPaypalSubscription(session,resource.id)
  }
  if (['BILLING.SUBSCRIPTION.CANCELLED','BILLING.SUBSCRIPTION.SUSPENDED','BILLING.SUBSCRIPTION.PAYMENT.FAILED'].includes(event.event_type)) {
    const subscriptionId = String(resource.id || resource.billing_agreement_id || '')
    const nextStatus = event.event_type.endsWith('PAYMENT.FAILED') ? 'past_due' : 'canceled'
    const {data:subscription} = await admin.from('subscriptions').select('id,user_id,status').eq('provider','paypal').eq('provider_subscription_id',subscriptionId).maybeSingle()
    if(subscription && subscription.status!==nextStatus) {
      const {error:updateError}=await admin.from('subscriptions').update({status:nextStatus}).eq('id',subscription.id)
      if(updateError) throw updateError
      await emitMerchantEvent(subscription.user_id,nextStatus==='past_due'?'subscription.payment_failed':'subscription.canceled',{subscription_id:subscriptionId})
    }
  }
  if (event.event_type === 'PAYMENT.SALE.COMPLETED') {
    const subscriptionId = String(resource.billing_agreement_id || '')
    const {data:session} = await admin.from('checkout_sessions').select('*').eq('provider','paypal').eq('provider_order_id',subscriptionId).maybeSingle()
    if(session) {
      const {data:existing} = await admin.from('payments').select('payment_id').eq('provider','paypal').eq('provider_capture_id',resource.id).maybeSingle()
      let paymentId = existing?.payment_id || null
      if(!existing && resource.id && Number(resource.amount?.total || 0) === Number(session.amount) && resource.amount?.currency === session.currency) {
        const {data:inserted,error:paymentError} = await admin.from('payments').insert({user_id:session.user_id,customer_name:session.customer_name || 'PayPal subscriber',customer_email:session.customer_email || 'unknown@example.com',amount:Number(resource.amount.total),currency:session.currency,payment_method:'PayPal',status:'succeeded',is_test:session.environment==='test',environment:session.environment,provider:'paypal',provider_order_id:subscriptionId,provider_capture_id:resource.id}).select('payment_id').single()
        if(paymentError && !String(paymentError.message).includes('duplicate key')) throw paymentError
        paymentId = inserted?.payment_id || null
      }
      const {data:subscription,error:subscriptionError}=await admin.from('subscriptions').select('id,customer_name,customer_email,product_name,billing_interval').eq('provider','paypal').eq('provider_subscription_id',subscriptionId).eq('user_id',session.user_id).maybeSingle()
      if(subscriptionError) throw subscriptionError
      if(subscription && resource.id) {
        const dueDate=new Date().toISOString().slice(0,10)
        const {data:invoice,error:invoiceError}=await admin.from('invoices').insert({user_id:session.user_id,customer_name:subscription.customer_name,customer_email:subscription.customer_email,description:`${subscription.product_name} subscription renewal`,amount:Number(resource.amount.total),currency:resource.amount.currency,status:'paid',due_date:dueDate,issued_at:new Date().toISOString(),paid_at:new Date().toISOString(),payment_id:paymentId,provider_payment_id:String(resource.id)}).select('id,amount,currency').maybeSingle()
        if(invoiceError && invoiceError.code!=='23505') throw invoiceError
        if(invoice) await emitMerchantEvent(session.user_id,'invoice.paid',{invoice_id:invoice.id,payment_id:paymentId,subscription_id:subscriptionId,amount:invoice.amount,currency:invoice.currency})
        const next=new Date()
        if(subscription.billing_interval==='monthly') next.setUTCMonth(next.getUTCMonth()+1)
        else next.setUTCFullYear(next.getUTCFullYear()+1)
        await admin.from('subscriptions').update({next_invoice_at:next.toISOString().slice(0,10)}).eq('id',subscription.id).eq('user_id',session.user_id)
      }
      await emitMerchantEvent(session.user_id,'subscription.payment_succeeded',{subscription_id:subscriptionId,payment_id:paymentId,provider_sale_id:resource.id,amount:resource.amount?.total,currency:resource.amount?.currency,environment:session.environment})
    }
  }
  await admin.from('webhook_events').update({processed_at:new Date().toISOString()}).eq('provider','paypal').eq('provider_event_id',event.id)
  return json({received:true,duplicate:false})
}

const publicSite = (Deno.env.get('YENDA_PUBLIC_URL') || 'https://yendapay.afrisoft.space').replace(/\/$/,'')
const apiSite = (Deno.env.get('YENDA_API_URL') || projectUrl).replace(/\/$/,'')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok',{headers:corsHeaders})
  const url = new URL(req.url)
  if (req.method === 'GET' && !url.searchParams.has('action') && url.searchParams.has('username')) {
    const username = String(url.searchParams.get('username') || '').trim().toLowerCase()
    const slug = String(url.searchParams.get('slug') || '').trim()
    if (/^[a-z0-9][a-z0-9-]{2,29}$/.test(username) && (!slug || /^[a-z0-9]{8,32}$/.test(slug))) {
      return Response.redirect(`${publicSite}/${encodeURIComponent(username)}${slug ? `/${encodeURIComponent(slug)}` : ''}`,302)
    }
  }
  if (req.method === 'GET' && url.searchParams.get('action') === 'checkout-info') {
    const username = String(url.searchParams.get('username') || '').trim().toLowerCase()
    const slug = String(url.searchParams.get('slug') || '').trim()
    if (!username) return json({error:'A payment page username is required.'},400,{'Cache-Control':'no-store'})
    const {data:profile,error:profileError} = await admin.from('merchant_profiles').select('user_id,username,business_name').eq('username',username).maybeSingle()
    if (profileError || !profile) return json({error:'This payment page is unavailable.'},404,{'Cache-Control':'no-store'})
    if (!slug) {
      const {data:links,error:linksError} = await admin.from('payment_links').select('slug,label,amount_mode,amount,currency,environment,billing_interval').eq('user_id',profile.user_id).eq('status','active').order('created_at',{ascending:false})
      if (linksError) return json({error:'Could not load this payment page. Please try again.'},500,{'Cache-Control':'no-store'})
      return json({merchant:{username:profile.username,business_name:profile.business_name},links:links||[]},200,{'Cache-Control':'no-store'})
    }
    const {data:link,error:linkError} = await admin.from('payment_links').select('id,user_id,label,amount_mode,amount,currency,environment,status,billing_interval').eq('slug',slug).maybeSingle()
    if (linkError || !link || link.status !== 'active' || link.user_id !== profile.user_id) return json({error:'This payment link is unavailable.'},404,{'Cache-Control':'no-store'})
    const {data:accounts,error:accountsError} = await admin.from('provider_accounts').select('provider').eq('user_id',link.user_id).eq('environment',link.environment)
    if (accountsError) return json({error:'Could not load the available payment methods. Please try again.'},500,{'Cache-Control':'no-store'})
    const providers = [...new Set((accounts||[]).map((account:any)=>account.provider))].filter((provider)=>provider==='paypal'&&['USD','EUR','GBP'].includes(link.currency)||provider==='paychangu'&&['USD','MWK'].includes(link.currency))
    if (!providers.length) return json({error:`The seller has not connected a provider that accepts ${link.currency} in ${link.environment==='test'?'Sandbox':'Live'} mode yet. Please contact the seller.`},409,{'Cache-Control':'no-store'})
    if (link.billing_interval && !providers.includes('paypal')) return json({error:'The seller has not connected PayPal for this subscription.'},409,{'Cache-Control':'no-store'})
    return json({merchant:{username:profile.username,business_name:profile.business_name},link,providers:link.billing_interval?['paypal']:providers},200,{'Cache-Control':'no-store'})
  }
  if (req.method === 'GET' && url.searchParams.get('action') === 'checkout-result') {
    const result = String(url.searchParams.get('result') || '')
    try {
      if (result === 'paypal-return' || result === 'subscription-return') {
        const sessionId = String(url.searchParams.get('session_id') || '')
        const providerId = String(url.searchParams.get(result === 'paypal-return' ? 'token' : 'subscription_id') || url.searchParams.get('token') || '')
        const {data:session,error} = await admin.from('checkout_sessions').select('*').eq('id',sessionId).eq('provider','paypal').maybeSingle()
        if (error) throw error
        if (!session || !providerId || session.provider_order_id !== providerId) throw new Error('This payment could not be verified.')
        if (result === 'paypal-return') await completeSession(session.id,providerId,session.user_id,session.environment)
        else {
          const subscription = await verifyPaypalSubscription(session,providerId)
          if (subscription.status !== 'ACTIVE') throw new Error('PayPal has not activated this subscription yet.')
        }
        return json({status:'complete',title:result==='paypal-return'?'Payment complete':'Subscription active',message:result==='paypal-return'?'Your payment was confirmed. You can close this page.':'PayPal confirmed your subscription. You can close this page.'},200,{'Cache-Control':'no-store'})
      }
      if (result === 'paychangu-return') {
        const txRef = String(url.searchParams.get('tx_ref') || '')
        const {data:session,error} = await admin.from('checkout_sessions').select('*').eq('provider','paychangu').eq('provider_order_id',txRef).maybeSingle()
        if (error) throw error
        if (!session) throw new Error('This payment could not be verified. Please contact the seller before retrying.')
        await verifyPaychanguTransaction(session)
        return json({status:'complete',title:'Payment complete',message:'Your payment was confirmed by PayChangu. You can close this page.'},200,{'Cache-Control':'no-store'})
      }
      return json({status:'cancelled',title:'Payment cancelled',message:'No payment was captured. You can return to the payment page to try again.'},200,{'Cache-Control':'no-store'})
    } catch (error) {
      return json({status:'pending',title:'Payment pending verification',message:error instanceof Error?error.message:'Please contact the seller before retrying.'},409,{'Cache-Control':'no-store'})
    }
  }
  if (req.method === 'POST' && url.searchParams.get('action') === 'paypal-webhook') {
    try { return await receivePaypalWebhook(req) }
    catch (error) { console.error('paypal webhook:',error); return json({error:'Webhook processing failed'},500) }
  }
  if (req.method === 'POST' && url.searchParams.get('action') === 'paychangu-webhook') {
    try { return await receivePaychanguWebhook(req) }
    catch (error) { console.error('paychangu webhook:',error); return json({error:'Webhook processing failed'},500) }
  }
  if (req.method === 'POST' && url.searchParams.get('action') === 'create-order') {
    const formRequest = !(req.headers.get('content-type') || '').includes('application/json')
    let checkoutReturn = `${publicSite}/`
    const checkoutFailure = (message:string,status=400) => {
      if (formRequest) {
        const target = new URL(checkoutReturn)
        target.searchParams.set('checkout_error',message.slice(0,220))
        return Response.redirect(target.toString(),303)
      }
      return json({error:message},status)
    }
    try {
      let input: any
      if ((req.headers.get('content-type') || '').includes('application/json')) input = await req.json()
      else { const form = await req.formData(); input = Object.fromEntries(form.entries()) }
      const slug = String(input.slug || '')
      const username = String(input.username || '').trim().toLowerCase()
      if (/^[a-z0-9][a-z0-9-]{2,29}$/.test(username) && /^[a-z0-9]{8,32}$/.test(slug)) checkoutReturn = `${publicSite}/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`
      const {data:link,error} = await admin.from('payment_links').select('id,user_id,label,amount_mode,amount,currency,environment,status,billing_interval,provider_plan_id').eq('slug',slug).maybeSingle()
      if (error) throw error
      if (!link || link.status !== 'active') return checkoutFailure('This payment link is unavailable.',404)
      const amount = link.amount_mode === 'customer' ? Number(input.amount) : Number(link.amount)
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000 || Math.abs(amount * 100 - Math.round(amount * 100)) >= 1e-7) return checkoutFailure('Enter an amount greater than zero, up to two decimal places, and no more than 1,000,000.')
      const provider = link.billing_interval ? 'paypal' : String(input.provider || '')
      const email = String(input.email || '').trim().toLowerCase().slice(0,254)
      const name = String(input.name || '').trim().slice(0,120)
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) return json({error:'Enter your name and a valid email.'},400)
      if(provider==='paypal' && !['USD','EUR','GBP'].includes(link.currency)) return checkoutFailure('PayPal does not accept this currency. Choose another payment method or contact the seller.')
      if(provider==='paychangu' && (!Number.isInteger(amount) || !['MWK','USD'].includes(link.currency))) return checkoutFailure('PayChangu accepts whole-number MWK or USD amounts. Choose a whole amount, or contact the seller.')
      if(!['paypal','paychangu'].includes(provider)) return checkoutFailure('Choose one of the available payment providers.')
      const {data:session,error:sessionError} = await admin.from('checkout_sessions').insert({user_id:link.user_id,payment_link_id:link.id,provider,environment:link.environment,amount,currency:link.currency,customer_name:name,customer_email:email}).select('id').single()
      if (sessionError) throw sessionError
      const providerWebhook = `${apiSite}/functions/v1/checkout`
      if(provider==='paypal') {
        const account = await paypalAccount(link.user_id,link.environment)
        const {base,token} = await paypalToken(account.client_id,account.clientSecret,link.environment)
        if(link.billing_interval) {
          if(!link.provider_plan_id) throw new Error('This subscription plan is not configured. Please contact the seller.')
          const names = name.split(/\s+/)
          const subscription = await paypalRequest(base,token,'/v1/billing/subscriptions','POST',{plan_id:link.provider_plan_id,custom_id:session.id,subscriber:{name:{given_name:names[0] || name,surname:names.slice(1).join(' ') || names[0] || name},email_address:email},application_context:{brand_name:'Yenda Pay',user_action:'SUBSCRIBE_NOW',shipping_preference:'NO_SHIPPING',return_url:`${publicSite}/?checkout=subscription-return&session_id=${session.id}`,cancel_url:`${publicSite}/?checkout=cancel`}},{'PayPal-Request-Id':`yenda-subscribe-${session.id}`})
          const approval = subscription.links?.find((item:any)=>item.rel === 'approve')?.href
          if(!approval || !subscription.id) throw new Error('PayPal did not return a subscription approval link.')
          const {error:updateError} = await admin.from('checkout_sessions').update({provider_order_id:subscription.id}).eq('id',session.id)
          if(updateError) throw updateError
          return Response.redirect(approval,303)
        }
        const order = await paypalRequest(base,token,'/v2/checkout/orders','POST',{intent:'CAPTURE',purchase_units:[{reference_id:session.id,custom_id:session.id,description:link.label.slice(0,127),amount:{currency_code:link.currency,value:amount.toFixed(2)}}],payment_source:{paypal:{experience_context:{brand_name:'Yenda Pay',user_action:'PAY_NOW',shipping_preference:'NO_SHIPPING',return_url:`${publicSite}/?checkout=paypal-return&session_id=${session.id}`,cancel_url:`${publicSite}/?checkout=cancel`}}}},{'PayPal-Request-Id':`yenda-order-${session.id}`})
        const approval = order.links?.find((item:any)=>item.rel === 'payer-action' || item.rel === 'approve')?.href
        if (!approval) throw new Error('PayPal did not return a checkout approval link.')
        const {error:updateError} = await admin.from('checkout_sessions').update({provider_order_id:order.id}).eq('id',session.id)
        if (updateError) throw updateError
        return Response.redirect(approval,303)
      }
      const account = await providerAccount(link.user_id,'paychangu',link.environment)
      const txRef = session.id
      await admin.from('checkout_sessions').update({provider_order_id:txRef}).eq('id',session.id)
      const parts = name.split(/\s+/)
      const response = await fetch('https://api.paychangu.com/payment',{method:'POST',headers:{Authorization:`Bearer ${account.credential}`,Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify({amount:String(amount),currency:link.currency,tx_ref:txRef,first_name:parts[0],last_name:parts.slice(1).join(' '),email,callback_url:`${providerWebhook}?action=paychangu-callback`,return_url:`${publicSite}/?checkout=paychangu-return`,customization:{title:'Yenda Pay',description:link.label},meta:{checkout_session_id:session.id}})})
      const result = await response.json().catch(()=>({}))
      const checkout = result.data?.checkout_url
      const providerMode = String(result.data?.data?.mode || result.data?.mode || '').toLowerCase()
      const expectedModes = link.environment === 'test' ? ['test','sandbox'] : ['live','production']
      if(!response.ok || result.status!=='success' || !checkout) throw new Error(result.message || 'PayChangu could not create this checkout.')
      if(!expectedModes.includes(providerMode)) throw new Error(`PayChangu returned ${providerMode || 'an unknown'} mode for this ${link.environment==='test'?'Sandbox':'Live'} payment. Check the connected API key.`)
      return Response.redirect(checkout,303)
    } catch (error) { console.error('create checkout:',error); return checkoutFailure(error instanceof Error?error.message:'Please try again.',500) }
  }
  if (req.method === 'GET') {
    const action = url.searchParams.get('action')
    if(action==='paychangu-callback' || action==='paychangu-return') {
      const txRef = url.searchParams.get('tx_ref') || ''
      const {data:session,error} = await admin.from('checkout_sessions').select('*').eq('provider','paychangu').eq('provider_order_id',txRef).maybeSingle()
      if(error || !session) return html('Payment not found','<h1>Payment could not be verified</h1><p>Please contact the seller before retrying.</p>')
      try { await verifyPaychanguTransaction(session); return html('Payment complete','<h1>Payment complete</h1><p>Your payment was confirmed by PayChangu. You can close this page.</p>') }
      catch(error) { return html('Payment pending',`<h1>Payment pending verification</h1><p>${String(error instanceof Error?error.message:'Please contact the seller.').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))}</p>`) }
    }
    if(action==='subscription-return') {
      const sessionId = url.searchParams.get('session_id') || ''
      const subscriptionId = url.searchParams.get('subscription_id') || url.searchParams.get('token') || ''
      try {
        const {data:session,error} = await admin.from('checkout_sessions').select('*').eq('id',sessionId).eq('provider','paypal').maybeSingle()
        if(error) throw error
        if(!session || !subscriptionId || session.provider_order_id !== subscriptionId) throw new Error('This subscription could not be verified.')
        const subscription = await verifyPaypalSubscription(session,subscriptionId)
        if(subscription.status !== 'ACTIVE') throw new Error('PayPal has not activated this subscription yet.')
        return html('Subscription active','<h1>Subscription active</h1><p>PayPal confirmed your subscription. You can close this page.</p>')
      } catch(error) { return html('Subscription pending',`<h1>Subscription pending</h1><p>${String(error instanceof Error?error.message:'Please contact the seller.').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))}</p>`) }
    }
    if (action === 'return') {
      const sessionId = url.searchParams.get('session_id') || ''
      const paypalOrderId = url.searchParams.get('token') || ''
      try {
        const {data:session,error} = await admin.from('checkout_sessions').select('id,user_id,environment,provider_order_id').eq('id',sessionId).maybeSingle()
        if (error) throw error
        if (!session || session.provider_order_id !== paypalOrderId) throw new Error('This checkout could not be verified.')
        await completeSession(session.id,paypalOrderId,session.user_id,session.environment)
        return html('Payment complete',`<h1>Payment complete</h1><p>Your payment was completed successfully. You can close this page.</p><p class="price">Thank you</p>`)
      } catch (error) { return html('Payment not completed',`<h1>Payment not completed</h1><p>${String(error instanceof Error?error.message:'Please contact the seller.').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))}</p>`) }
    }
    if (action === 'cancel') return html('Payment cancelled','<h1>Payment cancelled</h1><p>No payment was captured. You can close this page.</p>')
    const username = url.searchParams.get('username') || ''
    const slug = url.searchParams.get('slug') || ''
    if (username && !slug) {
      const {data:profile,error:profileError} = await admin.from('merchant_profiles').select('user_id,username,business_name').eq('username',username.toLowerCase()).maybeSingle()
      if(profileError || !profile) return html('Payment page unavailable','<h1>Payment page unavailable</h1><p>This username is invalid or has not been set up.</p>')
      const {data:links,error:linksError} = await admin.from('payment_links').select('slug,label,amount_mode,amount,currency,environment,billing_interval').eq('user_id',profile.user_id).eq('status','active').order('created_at',{ascending:false})
      if(linksError) return html('Payment page unavailable','<h1>Could not load this payment page</h1><p>Please try again later.</p>')
      const items = (links || []).map((item:any)=>`<a class="merchant-link" href="${publicSite}/${encodeURIComponent(profile.username)}/${encodeURIComponent(item.slug)}"><span><strong>${String(item.label).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))}</strong><small>${item.billing_interval ? `Subscription · ${item.billing_interval}` : item.amount_mode === 'customer' ? 'Choose your amount' : 'One-time payment'}</small></span><b>${item.amount_mode === 'customer' ? 'Pay what you choose' : new Intl.NumberFormat('en-US',{style:'currency',currency:item.currency}).format(Number(item.amount))}</b></a>`).join('')
      const profileHtml = items || '<p>This merchant has no active payment links yet.</p>'
      const response = html(profile.business_name || profile.username,`<h1>${String(profile.business_name || profile.username).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))}</h1><p>Choose an item to continue to secure checkout.</p><section>${profileHtml}</section>`)
      return new Response(response.body,{status:response.status,headers:{...Object.fromEntries(response.headers), 'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'none'"}})
    }
    const {data:link,error} = await admin.from('payment_links').select('id,user_id,label,amount_mode,amount,currency,environment,status,clicks,billing_interval').eq('slug',slug).maybeSingle()
    if (error || !link || link.status !== 'active') return html('Link unavailable','<h1>Payment link unavailable</h1><p>This link is inactive, invalid, or has expired.</p>')
    if(username) {
      const {data:profile} = await admin.from('merchant_profiles').select('user_id').eq('username',username.toLowerCase()).maybeSingle()
      if(!profile || profile.user_id !== link.user_id) return html('Link unavailable','<h1>Payment link unavailable</h1><p>This link does not belong to this merchant page.</p>')
    }
    const {data:accounts} = await admin.from('provider_accounts').select('provider').eq('user_id',link.user_id).eq('environment',link.environment)
    const connected = [...new Set((accounts || []).map((account:any)=>account.provider))].filter((provider)=>provider==='paypal'&&['USD','EUR','GBP'].includes(link.currency)||provider==='paychangu'&&['USD','MWK'].includes(link.currency))
    const fixedPrice = link.amount_mode !== 'customer'
    if(!connected.length) return html('Payments not set up',`<h1>${link.label}</h1>${fixedPrice ? `<p class="price">${new Intl.NumberFormat('en-US',{style:'currency',currency:link.currency}).format(Number(link.amount))}</p>` : ''}<p>The seller has not connected a compatible ${link.currency} provider in ${link.environment==='test'?'Sandbox':'Live'} mode yet. Please contact the seller.</p>`)
    if(link.billing_interval && !connected.includes('paypal')) return html('Subscriptions not set up',`<h1>${link.label}</h1><p>The seller's PayPal account is not connected for this subscription.</p>`)
    const providers = link.billing_interval ? '<option value="paypal">PayPal subscription</option>' : connected.map((provider)=>`<option value="${provider}">${provider==='paychangu'?'PayChangu':'PayPal'}</option>`).join('')
    const {error:clickError} = await admin.from('payment_links').update({clicks:(link.clicks || 0)+1}).eq('id',link.id)
    if (clickError) console.error('link click not recorded',clickError)
    const priceText = fixedPrice ? `${new Intl.NumberFormat('en-US',{style:'currency',currency:link.currency}).format(Number(link.amount))}${link.billing_interval ? ` / ${link.billing_interval==='monthly'?'month':'year'}` : ''}` : `Enter the amount you want to pay in ${link.currency}`
    const amountField = fixedPrice ? '' : `<label>Amount (${link.currency})<input name="amount" type="number" inputmode="decimal" min="0.01" max="1000000" step="0.01" required placeholder="Enter amount"></label>`
    return html('Secure checkout',`<h1>${link.billing_interval ? 'Subscribe to ' : 'Pay '}${link.label.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))}</h1><p class="price">${priceText}</p><p>Secure checkout · ${link.environment==='test'?'Sandbox':'Live'} mode</p><form method="post" action="${new URL(req.url).origin}/functions/v1/checkout?action=create-order"><input type="hidden" name="slug" value="${encodeURIComponent(slug)}"><label>Payment provider<select name="provider">${providers}</select></label>${amountField}<label>Your name<input name="name" autocomplete="name" required maxlength="120"></label><label>Email for your receipt<input name="email" type="email" autocomplete="email" required maxlength="254"></label><button type="submit">${link.billing_interval ? 'Continue to subscribe' : 'Continue to provider'}</button></form><p class="hint">${'Your payment details are entered on the provider\'s checkout. Yenda Pay does not handle card numbers.'}</p>`)
  }
  return json({error:'Not found'},404)
})
