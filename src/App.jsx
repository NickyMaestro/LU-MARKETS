import { useEffect, useState, useRef } from 'react'
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)

const fieldStyle = {display:'block',margin:'6px 0',padding:8,width:'100%',boxSizing:'border-box'}
const MAX_PHOTO = 5*1024*1024

// Same rule as lm_phone in the database
function kePhone(phone){
  const p = String(phone||'').replace(/[\s-]/g,'').replace(/^\+?254/,'0')
  return /^0[17]\d{8}$/.test(p) ? '254'+p.slice(1) : null
}

// Splits saved photos without breaking data:image links, which contain a comma
const photos = img => img ? img.split(/,(?=https?:|data:)/) : []

function waLink(phone, itemName){
  const p = kePhone(phone)
  if(!p) return null
  return `https://wa.me/${p}?text=${encodeURIComponent('Hi, I saw "'+itemName+'" on LUMARKETS. Is it still available?')}`
}

// Shrinks big phone photos before upload
function shrinkPhoto(file){
  if(file.size <= 1024*1024) return Promise.resolve(file)
  return new Promise((resolve)=>{
    const url = URL.createObjectURL(file)
    const img = new Image()
    const done = (result)=>{ URL.revokeObjectURL(url); resolve(result) }
    img.onload = ()=>{
      const scale = Math.min(1, 1600/Math.max(img.width,img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width*scale)
      canvas.height = Math.round(img.height*scale)
      const ctx = canvas.getContext('2d')
      if(!ctx) return done(file)
      ctx.fillStyle = '#fff'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(img,0,0,canvas.width,canvas.height)
      canvas.toBlob(blob=>done(blob ? new File([blob],'photo.jpg',{type:'image/jpeg'}) : file),'image/jpeg',0.8)
    }
    img.onerror = ()=>done(file)
    img.src = url
  })
}

// The buttons allowed for each order status (matches lm_admin_step)
const cancel = ['CANCELLED','Cancel']
const adminSteps = {
  'PENDING': [['APPROVED','Approve'],cancel],
  'APPROVED': [cancel],
  'PAYMENT_SENT': [['PAID','Mark Paid'],cancel],
  'PAID': [['ON DELIVERY','On Delivery'],cancel],
  'ON DELIVERY': [cancel],
  'DELIVERED': [['COMPLETED','Complete']],
}

export default function App(){
  const [items,setItems]=useState([]); const [cart,setCart]=useState([]); const [view,setView]=useState('shop')
  const [user,setUser]=useState(null)
  const [name,setName]=useState(''); const [phone,setPhone]=useState(''); const [loc,setLoc]=useState('')
  const [trackCode,setTrackCode]=useState(''); const [trackPhone,setTrackPhone]=useState(''); const [track,setTrack]=useState(null)
  const [trackedPhone,setTrackedPhone]=useState('')
  const [email,setEmail]=useState(''); const [pass,setPass]=useState('')
  const [admin,setAdmin]=useState(null); const [myItems,setMyItems]=useState([])
  const [search,setSearch]=useState(''); const [catFilter,setCatFilter]=useState('all')
  const [busy,setBusy]=useState(false)
  const userId=useRef(null)

  async function load(){
    const {data,error}=await supabase.rpc('lm_shop')
    if(error) return alert('Could not load items: '+error.message)
    setItems(data||[])
    // drop cart items that are no longer for sale
    setCart(c=>c.filter(x=>(data||[]).some(i=>i.id===x.id&&!i.sold)))
  }

  async function loadAdmin(showError){
    const id=userId.current
    if(!id) return
    const [a,m]=await Promise.all([supabase.rpc('lm_admin_data'), supabase.rpc('lm_my_items')])
    if(userId.current!==id) return // signed out or switched account while loading
    if(!a.error) setAdmin(a.data)
    else if(showError) alert(a.error.message)
    if(!m.error) setMyItems(m.data||[])
  }

  useEffect(()=>{
    load()
    const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,session)=>{
      const u=session?.user||null
      if(userId.current!==(u?.id||null)){ setAdmin(null); setMyItems([]) }
      userId.current=u?.id||null
      setUser(u)
      // Supabase calls must run outside this callback
      if(u) setTimeout(()=>loadAdmin(false),0)
    })
    return ()=>subscription.unsubscribe()
  },[])

  // Runs a database action and shows any error
  async function run(fn,args){
    const {error}=await supabase.rpc(fn,args)
    if(error) alert(error.message)
    return !error
  }

  async function checkout(){
    if(busy) return
    if(!cart.length) return alert('Cart is empty')
    if(cart.length>10) return alert('You can order up to 10 items at a time')
    if(name.trim().length<2||name.trim().length>60) return alert('Enter your full name (2 to 60 letters)')
    if(!kePhone(phone)) return alert('Enter a valid phone number, e.g. 0712 345 678')
    if(loc.trim().length<3||loc.trim().length>200) return alert('Enter your delivery location (3 to 200 letters)')
    setBusy(true)
    const {data,error}=await supabase.rpc('lm_book',{p_items:cart.map(i=>i.id),p_name:name.trim(),p_phone:phone.trim(),p_location:loc.trim()})
    setBusy(false)
    if(error){ load(); return alert(error.message) }
    setCart([]); setTrack(null); setTrackCode(data); setTrackPhone(phone.trim()); setView('track')
    load()
    alert('Order placed! Your code is: '+data+' — Save it to track & pay.')
  }

  async function doTrack(){
    const code=trackCode.trim(), ph=trackPhone.trim()
    if(!code||!ph) return alert('Enter your order code and phone number')
    const {data,error}=await supabase.rpc('lm_track',{p_code:code,p_phone:ph})
    if(error){ setTrack(null); return alert(error.message) }
    if(!data){ setTrack(null); return alert('Order not found. Check the code and phone number.') }
    setTrack(data); setTrackedPhone(ph)
  }

  // Pay, received and problem all act on the order shown on screen
  async function orderAction(fn,extra,successMessage){
    if(busy||!track) return
    setBusy(true)
    const args={p_code:track.code,p_phone:trackedPhone}
    const {data,error}=await supabase.rpc(fn,{...args,...extra})
    if(error){ setBusy(false); return alert(error.message) }
    if(data?.status) setTrack(data)
    else {
      const fresh=await supabase.rpc('lm_track',args)
      if(fresh.data) setTrack(fresh.data)
    }
    setBusy(false)
    if(successMessage) alert(successMessage)
  }
  function doPay(){
    const m=prompt('Paste your FULL M-Pesa message:')
    if(m?.trim()) orderAction('lm_pay',{p_message:m.trim()},'Payment sent! Admin will confirm.')
  }
  function reportProblem(){
    const t=prompt('What is the problem?')
    if(t?.trim()) orderAction('lm_problem',{p_text:t.trim()},'Problem reported.')
  }

  async function signUp(){
    const {data,error}=await supabase.auth.signUp({email:email.trim(),password:pass})
    if(error) return alert(error.message)
    alert(data.session ? 'Account created! You are signed in.' : 'Check your email to confirm your account, then Sign In.')
  }
  async function signIn(){
    const {error}=await supabase.auth.signInWithPassword({email:email.trim(),password:pass})
    if(error) return alert(error.message)
    setPass('')
    alert('Signed in!')
  }
  async function signOut(){
    const {error}=await supabase.auth.signOut()
    if(error) alert(error.message)
  }

  async function reportItem(id){
    const reason=prompt('Why are you reporting this item?')
    if(!reason?.trim()) return
    if(await run('lm_report',{p_item:id,p_reason:reason.trim()})) alert('Report sent. Thank you.')
  }
  async function removeItem(id){
    if(!confirm('Remove this item?')) return
    if(await run('lm_remove_item',{p_item:id})){ loadAdmin(true); load() }
  }
  async function adminStep(code,status){
    if(status==='CANCELLED'&&!confirm('Cancel order '+code+'?')) return
    await run('lm_admin_step',{p_code:code,p_status:status})
    loadAdmin(true); load()
  }
  async function dismissReport(id){
    if(await run('lm_dismiss_report',{p_id:id})) loadAdmin(true)
  }

  const total=cart.reduce((s,i)=>s+Number(i.price),0)
  const filtered = items.filter(i=>{
    const q = search.trim().toLowerCase()
    const matchQ = !q || (i.name||'').toLowerCase().includes(q) || (i.description||'').toLowerCase().includes(q)
    const matchC = catFilter==='all' || i.cat===catFilter
    return matchQ && matchC
  })

  const navStyle = {flex:'1 1 auto',padding:'8px 10px'}

  return <div style={{fontFamily:'system-ui',maxWidth:900,margin:'0 auto',padding:12,overflowX:'hidden',boxSizing:'border-box'}}>
    <header style={{display:'flex',flexDirection:'column',gap:8}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8}}>
        <h1 style={{margin:0,fontSize:22}}>🛒 LUMARKETS</h1>
        {user&&<span style={{fontSize:12,color:'#555',wordBreak:'break-all'}}>{user.email}</span>}
      </div>
      <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
        <button onClick={()=>{setView('shop'); load()}} style={navStyle}>Shop</button>
        <button onClick={()=>setView('cart')} style={navStyle}>Cart ({cart.length})</button>
        <button onClick={()=>setView('track')} style={navStyle}>Track / Pay</button>
        <button onClick={()=>setView('sell')} style={navStyle}>Sell</button>
        <button onClick={()=>{setView('account'); loadAdmin(false)}} style={navStyle}>Account</button>
        {user&&<button onClick={()=>{setView('admin'); loadAdmin(false)}} style={{...navStyle,background:'#000',color:'#fff'}}>Admin</button>}
      </div>
    </header>
    <p style={{color:'#555'}}>Buy & sell in Kenya. Pay after admin approves. Delivery KES 50.</p>

    {view==='shop'&&<div>
      <input placeholder="🔍 Search e.g. burner, fridge..." value={search} onChange={e=>setSearch(e.target.value)} style={{...fieldStyle,padding:10,borderRadius:8,border:'1px solid #ddd'}}/>
      <div style={{display:'flex',flexWrap:'wrap',gap:6,marginBottom:12}}>
        {['all','gas','sound','appliance','kitchen','fashion','other'].map(c=><button key={c} onClick={()=>setCatFilter(c)} style={{padding:'6px 12px',borderRadius:20,background:catFilter===c?'black':'#eee',color:catFilter===c?'white':'black',border:'none',textTransform:'capitalize'}}>{c==='all'?'All':c}</button>)}
      </div>
      <p style={{color:'#777',fontSize:13}}>{filtered.length} item(s) found</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(160px,1fr))',gap:12}}>
        {filtered.map(i=>{
          const allImgs = photos(i.img)
          const wa = waLink(i.phone||i.seller_phone||i.sellerPhone, i.name)
          const inCart = cart.some(c=>c.id===i.id)
          return <div key={i.id} style={{border:'1px solid #ddd',borderRadius:12,padding:10,minWidth:0}}>
            {allImgs[0]&&<img src={allImgs[0]} alt={i.name} style={{width:'100%',height:140,objectFit:'cover',borderRadius:8}}/>}
            {allImgs.length>1&&<div style={{display:'flex',gap:4,marginTop:4}}>{allImgs.map((u,idx)=><a key={idx} href={u} target="_blank" rel="noreferrer"><img src={u} alt={'Photo '+(idx+1)} style={{width:40,height:40,objectFit:'cover',borderRadius:6,border:'1px solid #ddd'}}/></a>)}</div>}
            <h3 style={{margin:'8px 0 4px',wordBreak:'break-word'}}>{i.name}</h3>
            <p style={{margin:0}}>{i.cond} • {i.cat}</p>
            <p>{i.description?.slice(0,80)}</p>
            <p><b>KES {i.price}</b> • {i.loc} • {i.seller}</p>
            {i.sold?<p style={{color:'red'}}>SOLD — in an order</p>:<>
              <button disabled={inCart} onClick={()=>setCart(c=>c.some(x=>x.id===i.id)?c:[...c,i])} style={{width:'100%',padding:8,marginBottom:6}}>{inCart?'In Cart ✓':'Add to Cart'}</button>
              {wa&&<a href={wa} target="_blank" rel="noreferrer" style={{display:'block',textAlign:'center',background:'#25D366',color:'white',padding:8,borderRadius:8,textDecoration:'none',fontWeight:'bold'}}>💬 WhatsApp Seller</a>}
            </>}
            <button onClick={()=>reportItem(i.id)} style={{marginTop:6,background:'none',border:'none',color:'#777',textDecoration:'underline',padding:0}}>Report item</button>
          </div>
        })}
        {filtered.length===0&&<p>No items found. Try another search or category.</p>}
      </div>
    </div>}

    {view==='cart'&&<div><h2>Your Cart</h2>
      {cart.map(i=><p key={i.id}>{i.name} — KES {i.price} <button onClick={()=>setCart(cart.filter(c=>c.id!==i.id))}>Remove</button></p>)}
      {cart.length===0?<p>Your cart is empty.</p>:<p><b>Subtotal: KES {total} + Delivery 50 = KES {total+50}</b></p>}
      <input placeholder="Your full name" value={name} onChange={e=>setName(e.target.value)} style={fieldStyle}/>
      <input type="tel" placeholder="Phone 0712 345 678" value={phone} onChange={e=>setPhone(e.target.value)} style={fieldStyle}/>
      <input placeholder="Delivery location" value={loc} onChange={e=>setLoc(e.target.value)} style={fieldStyle}/>
      <button onClick={checkout} disabled={busy||!cart.length} style={{padding:'10px 20px',background:busy||!cart.length?'#999':'black',color:'white',borderRadius:8}}>{busy?'Please wait...':'Place Order'}</button>
    </div>}

    {view==='track'&&<div><h2>Track / Pay</h2>
      <input placeholder="Order code e.g. LU1234567" value={trackCode} onChange={e=>setTrackCode(e.target.value)} style={fieldStyle}/>
      <input type="tel" placeholder="Phone used for order" value={trackPhone} onChange={e=>setTrackPhone(e.target.value)} style={fieldStyle}/>
      <button onClick={doTrack}>Track Order</button>
      {track&&<div style={{border:'1px solid #ddd',padding:12,marginTop:10}}>
        <p><b>{track.code}</b> — Status: <b>{track.status}</b></p>
        <p>Total: KES {track.total}</p>
        {track.items?.map((it,idx)=><p key={idx}>{it.name} — KES {it.price}</p>)}
        {track.status==='PENDING'&&<p>⏳ Waiting for admin approval.</p>}
        {track.status==='PAYMENT_SENT'&&<><p>⏳ Payment message sent. Waiting for admin to confirm.</p><button disabled={busy} onClick={doPay}>Paste M-Pesa Message Again</button></>}
        {track.problem&&<p style={{color:'red'}}>Your problem report has been sent.</p>}
        {track.status==='APPROVED'&&<><p>✅ Approved! Pay via M-Pesa, then paste message below.</p><button disabled={busy} onClick={doPay}>I Have Paid — Paste M-Pesa Message</button></>}
        {(track.status==='PAID'||track.status==='ON DELIVERY')&&<><button disabled={busy} onClick={()=>orderAction('lm_received')}>I Received It</button> <button disabled={busy} onClick={reportProblem}>Report Problem</button></>}
      </div>}
    </div>}

    {view==='sell'&&<div><h2>Sell an Item</h2>
      {!user&&<p>You must be signed in. Go to Account first.</p>}
      <SellForm user={user} onDone={()=>{load(); loadAdmin(false)}}/>
    </div>}

    {view==='account'&&<div><h2>Account</h2>
      <p>{user?`Signed in as ${user.email}`:'Not signed in'}</p>
      <input type="email" placeholder="Email" value={email} onChange={e=>setEmail(e.target.value)} style={fieldStyle}/>
      <input type="password" placeholder="Password" value={pass} onChange={e=>setPass(e.target.value)} style={fieldStyle}/>
      <button onClick={signUp}>Sign Up</button> <button onClick={signIn}>Sign In</button> <button onClick={signOut}>Sign Out</button>
      {user&&<><h3>My Items</h3>
        {myItems.length===0&&<p>No items yet.</p>}
        {myItems.map(i=><p key={i.id}>{i.name} — {i.status} — {i.order_status||''} {i.status==='available'&&<button onClick={()=>removeItem(i.id)}>Remove</button>}</p>)}
      </>}
    </div>}

    {view==='admin'&&<div><h2>Admin</h2>
      {!user?<p>Sign in first.</p>:!admin?<><p>Orders only show for the admin account.</p><button onClick={()=>loadAdmin(true)}>Load Admin</button></>:<>
        <button onClick={()=>loadAdmin(true)}>Refresh</button>
        <h3>Orders</h3>
        {admin.orders?.length===0&&<p>No orders yet.</p>}
        {admin.orders?.map(o=><div key={o.code} style={{border:'1px solid #ddd',padding:10,margin:8,wordBreak:'break-word'}}>
          <p><b>{o.code}</b> — {o.status} — {o.buyer} {o.buyer_phone} — {o.location} — KES {Number(o.subtotal)+Number(o.delivery_fee)}</p>
          {o.items?.map((it,idx)=><p key={idx}>{it.name} — Seller {it.seller} {it.phone} — Price {it.price} — Payout {it.payout}</p>)}
          {o.mpesa_code&&<p style={{background:'#f4f4f4',padding:8}}><b>M-Pesa {o.mpesa_code}</b><br/>{o.mpesa_message}</p>}
          {o.problem&&<p style={{color:'red'}}>Problem: {o.problem}</p>}
          {(adminSteps[o.status]||[]).map(([status,label])=><button key={status} onClick={()=>adminStep(o.code,status)} style={{marginRight:6,marginBottom:6}}>{label}</button>)}
        </div>)}
        <h3>Reports</h3>
        {admin.reports?.length===0&&<p>No reports.</p>}
        {admin.reports?.map(r=><p key={r.id}>{r.name} — {r.reason} <button onClick={()=>dismissReport(r.id)}>Dismiss</button></p>)}
        <h3>Listings</h3>
        {admin.items?.map(i=><p key={i.id}>{i.name} — KES {i.price} — {i.seller} {i.phone} — {i.status} {i.status==='available'&&<button onClick={()=>removeItem(i.id)}>Remove</button>}</p>)}
      </>}
    </div>}
  </div>
}

const emptyForm = {name:'',price:'',cat:'other',cond:'New',desc:'',seller:'',phone:'',loc:''}
const labels = {name:'Item name',price:'Price in KES',desc:'Description',seller:'Your name',phone:'Your phone',loc:'Your location'}

function SellForm({user,onDone}){
  const [f,setF]=useState(emptyForm)
  const set=(k,v)=>setF(prev=>({...prev,[k]:v}))
  const [files,setFiles]=useState([null,null,null])
  const [previews,setPreviews]=useState(['','',''])
  const [uploading,setUploading]=useState(false)
  const [processing,setProcessing]=useState(0)
  const camRefs=[useRef(null),useRef(null),useRef(null)]
  const galRefs=[useRef(null),useRef(null),useRef(null)]

  const setPhoto=(idx,file)=>{
    setFiles(prev=>prev.map((x,i)=>i===idx?file:x))
    const url=file?URL.createObjectURL(file):''
    setPreviews(prev=>prev.map((x,i)=>i===idx?url:x))
  }

  async function pickFile(e,idx){
    const input=e.target
    const original=input.files[0]
    input.value='' // lets the same photo be picked again
    if(!original) return
    if(!original.type.startsWith('image/')) return alert('Please pick an image')
    setProcessing(n=>n+1)
    const file=await shrinkPhoto(original)
    setProcessing(n=>n-1)
    if(file.size>MAX_PHOTO) return alert('Photo too big, max 5MB')
    setPhoto(idx,file)
  }

  async function uploadAll(){
    const urls=[]
    for(let idx=0;idx<3;idx++){
      const file=files[idx]; if(!file) continue
      const ext=file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : 'jpg'
      const path=`${user.id}/${Date.now()}_${idx}.${ext}`
      const {error}=await supabase.storage.from('item-photos').upload(path,file,{upsert:false})
      if(error) throw error
      urls.push(supabase.storage.from('item-photos').getPublicUrl(path).data.publicUrl)
    }
    return urls
  }

  async function submit(){
    if(uploading||processing) return
    if(!user) return alert('Sign in first')
    if(!files[0]) return alert('Photo 1 is compulsory — please take or choose Photo 1 first')
    if(f.name.trim().length<3||f.name.trim().length>80) return alert('Item name must be 3 to 80 letters')
    const priceText=f.price.replace(/[,\s]/g,'')
    if(!/^\d+$/.test(priceText)||Number(priceText)<20||Number(priceText)>200000) return alert('Price must be a whole number from KES 20 to 200,000')
    if(f.seller.trim().length<2||f.seller.trim().length>60) return alert('Your name must be 2 to 60 letters')
    if(!kePhone(f.phone)) return alert('Enter a valid phone number, e.g. 0712 345 678')
    if(f.loc.trim().length<2||f.loc.trim().length>100) return alert('Your location must be 2 to 100 letters')
    if(f.desc.trim().length>600) return alert('Description is too long (600 letters max)')
    setUploading(true)
    try{
      const urls=await uploadAll()
      const {error}=await supabase.rpc('lm_add_item',{p_name:f.name.trim(),p_price:Number(priceText),p_cat:f.cat,p_cond:f.cond,p_desc:f.desc.trim(),p_seller:f.seller.trim(),p_phone:f.phone.trim(),p_loc:f.loc.trim(),p_img:urls.join(',')})
      if(error) throw error
      alert('Item added with '+urls.length+' photo(s)!')
      setFiles([null,null,null]); setPreviews(['','','']); setF(emptyForm)
      onDone()
    }catch(e){ alert(e.message) }
    finally{ setUploading(false) }
  }

  const blocked = !files[0]||uploading||processing>0

  return <div>
    {Object.keys(labels).map(k=><input key={k} placeholder={labels[k]} inputMode={k==='price'?'numeric':k==='phone'?'tel':'text'} value={f[k]} onChange={e=>set(k,e.target.value)} style={fieldStyle}/>)}
    <select value={f.cat} onChange={e=>set('cat',e.target.value)}>{['gas','sound','appliance','kitchen','fashion','other'].map(c=><option key={c} value={c}>{c}</option>)}</select>
    <select value={f.cond} onChange={e=>set('cond',e.target.value)}><option>New</option><option>Used - Like New</option><option>Used - Good</option></select>

    <p style={{marginTop:14}}><b>Photos — Max 3, Photo 1 is compulsory</b></p>
    {[0,1,2].map(idx=>(
      <div key={idx} style={{border:'1px solid #ddd',borderRadius:10,padding:10,margin:'8px 0'}}>
        <p style={{margin:'0 0 6px'}}><b>Photo {idx+1}{idx===0?' * REQUIRED':''}</b></p>
        {previews[idx]&&<img src={previews[idx]} alt={'Photo '+(idx+1)} style={{width:'100%',height:140,objectFit:'cover',borderRadius:8,marginBottom:6}}/>}
        <input ref={camRefs[idx]} type="file" accept="image/*" capture="environment" style={{display:'none'}} onChange={e=>pickFile(e,idx)}/>
        <input ref={galRefs[idx]} type="file" accept="image/*" style={{display:'none'}} onChange={e=>pickFile(e,idx)}/>
        <button type="button" disabled={uploading} onClick={()=>camRefs[idx].current.click()} style={{padding:'8px 12px',marginRight:6,background:'black',color:'white',borderRadius:8}}>📷 Take Photo</button>
        <button type="button" disabled={uploading} onClick={()=>galRefs[idx].current.click()} style={{padding:'8px 12px',marginRight:6}}>🖼️ Choose from Gallery</button>
        {previews[idx]&&<button type="button" disabled={uploading} onClick={()=>setPhoto(idx,null)}>Remove</button>}
      </div>
    ))}

    <button onClick={submit} disabled={blocked} style={{padding:'10px 20px',background:blocked?'#999':'black',color:'white',borderRadius:8,marginTop:8}}>{uploading?'Uploading photos...':processing?'Preparing photo...':'Add Item'}</button>
    {!files[0]&&<p style={{color:'red'}}>⚠️ Add Photo 1 to enable Add Item</p>}
  </div>
}