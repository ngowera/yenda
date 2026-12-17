import { admin, vaultRead } from './platform.ts'

async function sign(payload: string, secret: string, timestamp: string) {
  const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const signature = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${timestamp}.${payload}`))
  return Array.from(new Uint8Array(signature),b=>b.toString(16).padStart(2,'0')).join('')
}

export async function emitMerchantEvent(userId: string, eventType: string, data: Record<string,unknown>) {
  const eventId = `evt_${crypto.randomUUID().replaceAll('-','')}`
  const payload = JSON.stringify({id:eventId,type:eventType,created_at:new Date().toISOString(),data})
  const {data:endpoints,error} = await admin.from('webhook_endpoints').select('id,url,signing_secret_vault_id').eq('user_id',userId).eq('enabled',true)
  if (error) throw error
  for (const endpoint of endpoints || []) {
    const {data:delivery,error:queueError} = await admin.from('webhook_deliveries')
      .insert({endpoint_id:endpoint.id,user_id:userId,event_id:eventId,event_type:eventType,payload:JSON.parse(payload)})
      .select('id').maybeSingle()
    if (queueError) throw queueError
    if (!delivery) continue
    try {
      const timestamp = `${Math.floor(Date.now()/1000)}`
      const signature = await sign(payload,await vaultRead(endpoint.signing_secret_vault_id),timestamp)
      const response = await fetch(endpoint.url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Yenda-Event':eventType,'X-Yenda-Signature':`t=${timestamp},v1=${signature}`},body:payload,signal:AbortSignal.timeout(8000)})
      const errorText=response.ok?null:`HTTP ${response.status}`
      const {error:updateError}=await admin.from('webhook_deliveries').update({attempt_count:1,last_status_code:response.status,last_error:errorText,delivered_at:response.ok?new Date().toISOString():null,next_attempt_at:new Date(Date.now()+60_000).toISOString()}).eq('id',delivery.id)
      if(updateError) throw updateError
    } catch (error) {
      const {error:updateError}=await admin.from('webhook_deliveries').update({attempt_count:1,last_error:String(error).slice(0,500),next_attempt_at:new Date(Date.now()+60_000).toISOString()}).eq('id',delivery.id)
      if(updateError) console.error('Could not record merchant webhook delivery failure:',updateError)
    }
  }
}
