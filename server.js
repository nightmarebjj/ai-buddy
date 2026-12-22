import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import pg from "pg";
import crypto from "node:crypto";
import dotenv from "dotenv";
dotenv.config();

const app=express();
const PORT=process.env.PORT||10000;
const JWT_SECRET=process.env.JWT_SECRET;
if(!JWT_SECRET) console.warn("JWT_SECRET is missing; auth endpoints will not start securely.");
const pool=process.env.DATABASE_URL?new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL.includes("localhost")?false:{rejectUnauthorized:false},max:5}):null;
const allowed=(process.env.ALLOWED_ORIGINS||"https://ai-buddy-z5kz.onrender.com,http://localhost:5173").split(",").map(x=>x.trim());
app.use(helmet({crossOriginResourcePolicy:{policy:"cross-origin"}}));
app.use(cors({origin(origin,cb){if(!origin||allowed.includes(origin))return cb(null,true);cb(new Error("Origin not allowed"));},credentials:true}));
app.use(express.json({limit:"18mb"}));
app.use(rateLimit({windowMs:15*60*1000,limit:180,standardHeaders:true,legacyHeaders:false,skip:req=>['/health','/ready','/api/health','/api/ai/status'].includes(req.path)}));
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const schema=`
CREATE TABLE IF NOT EXISTS parents(id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, buddy_number TEXT UNIQUE, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS children(id UUID PRIMARY KEY, parent_id UUID REFERENCES parents(id) ON DELETE CASCADE, display_name TEXT NOT NULL, age_band TEXT NOT NULL, buddy_code TEXT UNIQUE NOT NULL, username TEXT, password_hash TEXT, voice_allowed BOOLEAN NOT NULL DEFAULT false, speak_allowed BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS game_permissions(child_id UUID REFERENCES children(id) ON DELETE CASCADE, game_key TEXT NOT NULL, approved BOOLEAN NOT NULL DEFAULT false, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(child_id,game_key));
CREATE TABLE IF NOT EXISTS parent_instructions(id UUID PRIMARY KEY, child_id UUID REFERENCES children(id) ON DELETE CASCADE, instruction TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS link_requests(id UUID PRIMARY KEY, child_id UUID REFERENCES children(id) ON DELETE CASCADE, requester_email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS adult_accounts(id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, buddy_number TEXT UNIQUE NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS parent_requests(id UUID PRIMARY KEY, child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE, parent_id UUID NOT NULL REFERENCES parents(id) ON DELETE CASCADE, request TEXT NOT NULL, response TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT now(), responded_at TIMESTAMPTZ);
`;
let dbReady=false;
async function init(){if(!pool){console.warn("DATABASE_URL is missing; database-backed features are disabled.");return;}await pool.query(schema);await pool.query("ALTER TABLE parents ADD COLUMN IF NOT EXISTS buddy_number TEXT");await pool.query("ALTER TABLE children ADD COLUMN IF NOT EXISTS username TEXT");await pool.query("ALTER TABLE children ADD COLUMN IF NOT EXISTS password_hash TEXT");await pool.query("ALTER TABLE children ADD COLUMN IF NOT EXISTS voice_allowed BOOLEAN NOT NULL DEFAULT false");await pool.query("ALTER TABLE children ADD COLUMN IF NOT EXISTS speak_allowed BOOLEAN NOT NULL DEFAULT true");await pool.query("UPDATE parents SET buddy_number=lpad((100000+floor(random()*900000))::int::text,6,'0') WHERE buddy_number IS NULL");await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS parents_buddy_number_unique ON parents(buddy_number)");await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS children_username_unique ON children(lower(username)) WHERE username IS NOT NULL");dbReady=true;console.log("AI Buddy database ready");}
const auth=(req,res,next)=>{if(!JWT_SECRET)return res.status(503).json({error:"Parent account security is not configured yet."});try{const h=req.headers.authorization||"";const token=h.startsWith("Bearer ")?h.slice(7):"";req.user=jwt.verify(token,JWT_SECRET);next()}catch{res.status(401).json({error:"Please sign in again."})}};
const isParent=(req,res,next)=>req.user.role==="parent"?next():res.status(403).json({error:"Parent permission required."});
const needDatabase=(req,res,next)=>{if(!pool||!dbReady)return res.status(503).json({error:"Sign-in is not ready yet because the Buddy account database has not been connected. Please ask the app owner to finish the database setup."});next();};
app.get("/health",(req,res)=>res.json({ok:true,service:"AI Buddy API",database:dbReady,ai:Boolean(process.env.OPENAI_API_KEY)}));
app.get("/ready",asyncRoute(async(req,res)=>{if(!pool||!dbReady)return res.status(503).json({ok:false,database:false,missing:!pool?"DATABASE_URL":"database connection"});await pool.query("SELECT 1");res.json({ok:true,database:true})}));

async function makeBuddyNumber(table){
 for(let i=0;i<30;i++){
  const number=String(100000+crypto.randomInt(0,900000));
  const q=await pool.query("SELECT 1 FROM "+table+" WHERE buddy_number=$1",[number]);
  if(!q.rowCount)return number;
 }
 throw new Error("Could not generate a unique Buddy number. Please try again.");
}
app.post("/api/adult/register",needDatabase,asyncRoute(async(req,res)=>{
 const email=String(req.body.email||"").trim().toLowerCase(),password=String(req.body.password||"");
 if(!/^\S+@\S+\.\S+$/.test(email)||password.length<10)return res.status(400).json({error:"Use a valid email and a password with at least 10 characters."});
 const id=crypto.randomUUID(),hash=await bcrypt.hash(password,12),number=await makeBuddyNumber("adult_accounts");
 try{await pool.query("INSERT INTO adult_accounts(id,email,password_hash,buddy_number) VALUES($1,$2,$3,$4)",[id,email,hash,number])}
 catch(e){if(e.code==="23505")return res.status(409).json({error:"An account with that email already exists."});throw e}
 const token=jwt.sign({sub:id,role:"adult"},JWT_SECRET,{expiresIn:"7d"});
 res.status(201).json({token,account:{id,email,buddyNumber:number,role:"adult"}});
}));
app.post("/api/adult/login",needDatabase,asyncRoute(async(req,res)=>{
 const email=String(req.body.email||"").trim().toLowerCase(),password=String(req.body.password||"");
 const q=await pool.query("SELECT id,email,password_hash,buddy_number FROM adult_accounts WHERE email=$1",[email]);
 if(!q.rowCount||!await bcrypt.compare(password,q.rows[0].password_hash))return res.status(401).json({error:"Email or password is incorrect."});
 const a=q.rows[0],token=jwt.sign({sub:a.id,role:"adult"},JWT_SECRET,{expiresIn:"7d"});
 res.json({token,account:{id:a.id,email:a.email,buddyNumber:a.buddy_number,role:"adult"}});
}));
app.post("/api/child/register",needDatabase,asyncRoute(async(req,res)=>{
 const parentNumber=String(req.body.parentNumber||"").trim(),name=String(req.body.name||"").trim().slice(0,50),username=String(req.body.username||"").trim().toLowerCase(),password=String(req.body.password||""),ageBand=String(req.body.ageBand||"");
 if(!/^\d{6}$/.test(parentNumber))return res.status(400).json({error:"Enter your parent's 6-digit Buddy number."});
 if(!name||!/^[a-z0-9_.-]{3,24}$/.test(username)||password.length<8||!["under13","13to17"].includes(ageBand))return res.status(400).json({error:"Enter your name, a username (3–24 letters/numbers), a password with at least 8 characters, and an age group."});
 const parent=await pool.query("SELECT id FROM parents WHERE buddy_number=$1",[parentNumber]);
 if(!parent.rowCount)return res.status(404).json({error:"That parent Buddy number was not found. Ask your parent to check it."});
 const id=crypto.randomUUID(),hash=await bcrypt.hash(password,12),code=String(100000+crypto.randomInt(0,900000));
 try{
  const child=await pool.query("INSERT INTO children(id,parent_id,display_name,age_band,buddy_code,username,password_hash) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,display_name,age_band,username",[id,parent.rows[0].id,name,ageBand,code,username,hash]);
  for(const game of ["brain-puzzles","creative-studio","dino-discovery","music-games"])await pool.query("INSERT INTO game_permissions(child_id,game_key,approved) VALUES($1,$2,false)",[id,game]);
  const token=jwt.sign({sub:id,role:"child"},JWT_SECRET,{expiresIn:"30d"});
  res.status(201).json({token,child:child.rows[0],buddyNumber:code});
 }catch(e){if(e.code==="23505")return res.status(409).json({error:"That username is already taken. Choose another one."});throw e}
}));
app.post("/api/auth/register",needDatabase,asyncRoute(async(req,res)=>{const email=String(req.body.email||"").trim().toLowerCase(),password=String(req.body.password||"");if(!/^\S+@\S+\.\S+$/.test(email)||password.length<10)return res.status(400).json({error:"Use a valid email and a password with at least 10 characters."});const id=crypto.randomUUID(),hash=await bcrypt.hash(password,12),buddyNumber=await makeBuddyNumber("parents");try{await pool.query("INSERT INTO parents(id,email,password_hash,buddy_number) VALUES($1,$2,$3,$4)",[id,email,hash,buddyNumber])}catch(e){if(e.code==="23505")return res.status(409).json({error:"An account with that email already exists."});throw e}const token=jwt.sign({sub:id,role:"parent"},JWT_SECRET,{expiresIn:"7d"});res.status(201).json({token,parent:{id,email,buddyNumber}})}));
app.post("/api/auth/login",needDatabase,asyncRoute(async(req,res)=>{const email=String(req.body.email||"").trim().toLowerCase(),password=String(req.body.password||"");const q=await pool.query("SELECT id,email,password_hash,buddy_number FROM parents WHERE email=$1",[email]);if(!q.rowCount||!await bcrypt.compare(password,q.rows[0].password_hash))return res.status(401).json({error:"Email or password is incorrect."});const p=q.rows[0],token=jwt.sign({sub:p.id,role:"parent"},JWT_SECRET,{expiresIn:"7d"});res.json({token,parent:{id:p.id,email:p.email,buddyNumber:p.buddy_number}})}));
app.post("/api/children",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const name=String(req.body.name||"").trim().slice(0,50),ageBand=String(req.body.ageBand||"");if(!name||!["under13","13to17","adult"].includes(ageBand))return res.status(400).json({error:"Enter a name and choose an age group."});let code;for(let i=0;i<8;i++){code=String(100000+crypto.randomInt(0,900000));try{const id=crypto.randomUUID();const child=await pool.query("INSERT INTO children(id,parent_id,display_name,age_band,buddy_code) VALUES($1,$2,$3,$4,$5) RETURNING id,display_name,age_band,buddy_code",[id,req.user.sub,name,ageBand,code]);for(const game of ["brain-puzzles","creative-studio","dino-discovery","music-games"])await pool.query("INSERT INTO game_permissions(child_id,game_key,approved) VALUES($1,$2,false)",[id,game]);return res.status(201).json({child:child.rows[0]})}catch(e){if(e.code!=="23505")throw e}}res.status(500).json({error:"Could not create a Buddy profile. Try again."})}));
app.get("/api/children",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT id,display_name,age_band,buddy_code FROM children WHERE parent_id=$1 ORDER BY created_at",[req.user.sub]);res.json({children:q.rows})}));
app.get("/api/children/:id/permissions",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const q=await pool.query("SELECT game_key,approved FROM game_permissions WHERE child_id=$1 ORDER BY game_key",[req.params.id]);res.json({permissions:q.rows})}));
app.put("/api/children/:id/permissions/:game",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const allowedGames=["brain-puzzles","creative-studio","dino-discovery","music-games"];if(!allowedGames.includes(req.params.game))return res.status(400).json({error:"Unknown game."});const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const approved=req.body.approved===true;await pool.query("INSERT INTO game_permissions(child_id,game_key,approved) VALUES($1,$2,$3) ON CONFLICT(child_id,game_key) DO UPDATE SET approved=EXCLUDED.approved,updated_at=now()",[req.params.id,req.params.game,approved]);res.json({game:req.params.game,approved})}));
app.post("/api/children/:id/instructions",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const instruction=String(req.body.instruction||"").trim().slice(0,1000);if(!instruction)return res.status(400).json({error:"Write a parent instruction first."});const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);await pool.query("UPDATE parent_instructions SET active=false WHERE child_id=$1",[req.params.id]);const q=await pool.query("INSERT INTO parent_instructions(id,child_id,instruction) VALUES($1,$2,$3) RETURNING id,instruction,created_at",[crypto.randomUUID(),req.params.id,instruction]);res.status(201).json({instruction:q.rows[0]})}));
app.get("/api/children/:id/instructions",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const q=await pool.query("SELECT id,instruction,created_at FROM parent_instructions WHERE child_id=$1 AND active=true ORDER BY created_at DESC LIMIT 1",[req.params.id]);res.json({instruction:q.rows[0]||null})}));
app.get("/api/child/lookup/:code",needDatabase,asyncRoute(async(req,res)=>{const code=String(req.params.code||"");const q=await pool.query("SELECT id,display_name,age_band FROM children WHERE buddy_code=$1",[code]);if(!q.rowCount)return res.sendStatus(404);res.json({child:q.rows[0]})}));

const childAuth=(req,res,next)=>{if(!JWT_SECRET)return res.status(503).json({error:"Child account security is not configured yet."});try{const h=req.headers.authorization||"";const token=h.startsWith("Bearer ")?h.slice(7):"";req.user=jwt.verify(token,JWT_SECRET);if(req.user.role!=="child")return res.sendStatus(403);next()}catch{res.status(401).json({error:"Enter your Buddy code again."})}};
app.post("/api/child/session",needDatabase,asyncRoute(async(req,res)=>{const username=String(req.body.username||"").trim().toLowerCase(),password=String(req.body.password||"");const q=await pool.query("SELECT id,display_name,age_band,username,password_hash,buddy_code FROM children WHERE lower(username)=$1",[username]);if(!q.rowCount||!q.rows[0].password_hash||!await bcrypt.compare(password,q.rows[0].password_hash))return res.status(401).json({error:"Username or password is incorrect."});const child=q.rows[0],token=jwt.sign({sub:child.id,role:"child"},JWT_SECRET,{expiresIn:"30d"});res.json({token,child:{id:child.id,display_name:child.display_name,age_band:child.age_band,username:child.username},buddyNumber:child.buddy_code})}));
app.get("/api/child/permissions",childAuth,needDatabase,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT game_key,approved FROM game_permissions WHERE child_id=$1",[req.user.sub]);res.json({permissions:q.rows})}));
app.get("/api/child/instruction",childAuth,needDatabase,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT instruction FROM parent_instructions WHERE child_id=$1 AND active=true ORDER BY created_at DESC LIMIT 1",[req.user.sub]);res.json({instruction:q.rows[0]?.instruction||null})}));
app.get("/api/child/settings",childAuth,needDatabase,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT voice_allowed,speak_allowed FROM children WHERE id=$1",[req.user.sub]);if(!q.rowCount)return res.sendStatus(404);res.json({settings:{voiceAllowed:q.rows[0].voice_allowed,speakAllowed:q.rows[0].speak_allowed}})}));
app.get("/api/children/:id/settings",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT voice_allowed,speak_allowed FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!q.rowCount)return res.sendStatus(404);res.json({settings:{voiceAllowed:q.rows[0].voice_allowed,speakAllowed:q.rows[0].speak_allowed}})}));
app.put("/api/children/:id/settings",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{if(typeof req.body.voiceAllowed!=="boolean"||typeof req.body.speakAllowed!=="boolean")return res.status(400).json({error:"Choose both voice settings."});const q=await pool.query("UPDATE children SET voice_allowed=$1,speak_allowed=$2 WHERE id=$3 AND parent_id=$4 RETURNING voice_allowed,speak_allowed",[req.body.voiceAllowed,req.body.speakAllowed,req.params.id,req.user.sub]);if(!q.rowCount)return res.sendStatus(404);res.json({settings:{voiceAllowed:q.rows[0].voice_allowed,speakAllowed:q.rows[0].speak_allowed}})}));
app.post("/api/child/ask-parent",childAuth,needDatabase,asyncRoute(async(req,res)=>{const request=String(req.body.request||"").trim().slice(0,500);if(!request)return res.status(400).json({error:"Tell Buddy what you want to ask."});const q=await pool.query("SELECT parent_id FROM children WHERE id=$1",[req.user.sub]);if(!q.rowCount)return res.sendStatus(404);const saved=await pool.query("INSERT INTO parent_requests(id,child_id,parent_id,request) VALUES($1,$2,$3,$4) RETURNING id,request,status,created_at",[crypto.randomUUID(),req.user.sub,q.rows[0].parent_id,request]);res.status(202).json({request:saved.rows[0],message:"Your question was sent to your parent. Buddy will stay here while you wait."})}));
app.get("/api/child/parent-response",childAuth,needDatabase,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT id,request,response,status,responded_at FROM parent_requests WHERE child_id=$1 AND status='answered' ORDER BY responded_at DESC LIMIT 1",[req.user.sub]);if(!q.rowCount)return res.json({response:null});const item=q.rows[0];await pool.query("UPDATE parent_requests SET status='delivered' WHERE id=$1 AND status='answered'",[item.id]);res.json({response:item})}));
app.get("/api/children/:id/requests",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const q=await pool.query("SELECT id,request,response,status,created_at,responded_at FROM parent_requests WHERE child_id=$1 ORDER BY created_at DESC LIMIT 30",[req.params.id]);res.json({requests:q.rows})}));
app.post("/api/children/:id/requests/:requestId/respond",auth,isParent,needDatabase,asyncRoute(async(req,res)=>{const response=String(req.body.response||"").trim().slice(0,1000);if(!response)return res.status(400).json({error:"Write a response first."});const q=await pool.query("UPDATE parent_requests SET response=$1,status='answered',responded_at=now() WHERE id=$2 AND child_id=$3 AND parent_id=$4 AND status='pending' RETURNING id,status,responded_at",[response,req.params.requestId,req.params.id,req.user.sub]);if(!q.rowCount)return res.status(404).json({error:"That request is no longer waiting for a response."});res.json({request:q.rows[0]})}));


const aiReady=()=>Boolean(process.env.OPENAI_API_KEY);
app.get("/api/health",(req,res)=>res.json({ok:true,service:"AI Buddy API",database:dbReady,aiConfigured:aiReady(),ai:false,chatModel:process.env.OPENAI_CHAT_MODEL||"gpt-4.1-mini"}));
const childSafeInstructions="You are Buddy, a warm, patient, age-aware learning companion for a child. Guide the child through any activity one small step at a time. Ask what they want to do, explain clearly, encourage effort, and adapt to their age and skill. Never pretend to see, hear, or do something you cannot. Do not provide sexual content, dangerous instructions, self-harm guidance, illegal activity assistance, or instructions for bypassing parental controls. For cooking, tools, outdoor activities, purchases, downloads, sharing personal information, or anything with meaningful risk, pause and ask the child to get a parent or trusted grown-up. Parent instructions have priority over the child's preferences unless they conflict with safety or law. If a parent instruction says no, calmly enforce it. Keep replies concise and conversational, suitable for spoken aloud.";
app.get("/api/ai/status",(req,res)=>res.json({ready:aiReady(),voice:"server-transcription",chat:"responses-api"}));
app.post("/api/ai/chat",auth,needDatabase,asyncRoute(async(req,res)=>{
 if(!aiReady())return res.status(503).json({error:"Buddy's AI brain is not connected yet. A parent needs to add the OPENAI_API_KEY in the Render API service settings."});
 const message=String(req.body.message||"").trim().slice(0,4000);
 if(!message)return res.status(400).json({error:"Send a message first."});
 let parentInstruction="";if(req.user.role==="child"){const p=await pool.query("SELECT pi.instruction,c.age_band,(SELECT id FROM parent_requests pr WHERE pr.child_id=c.id AND pr.status='delivered' ORDER BY responded_at DESC LIMIT 1) AS parent_request_id,(SELECT response FROM parent_requests pr WHERE pr.child_id=c.id AND pr.status='delivered' ORDER BY responded_at DESC LIMIT 1) AS parent_response FROM children c LEFT JOIN parent_instructions pi ON pi.child_id=c.id AND pi.active=true WHERE c.id=$1 ORDER BY pi.created_at DESC LIMIT 1",[req.user.sub]);parentInstruction=p.rows[0]?.instruction||"";var childAgeBand=p.rows[0]?.age_band||"unknown";var parentRequestId=p.rows[0]?.parent_request_id||null;var parentResponse=p.rows[0]?.parent_response||"";}
 const activity=String(req.body.activity||"").trim().slice(0,100);
 const instructions=childSafeInstructions+(req.user.role==='child'?"\n\nCHILD AGE GROUP: "+(typeof childAgeBand==='undefined'?'unknown':childAgeBand)+". Match vocabulary, examples, and independence to this age group; if the exact age matters for safety, ask the child to check with a parent.":"")+(parentInstruction?"\n\nPARENT INSTRUCTIONS (highest priority, except safety and law): "+parentInstruction:"")+(parentResponse?"\n\nLATEST PARENT RESPONSE (this is the parent's direct answer to the child's request; follow it as the parent's current decision unless it conflicts with safety or law): "+parentResponse:"")+(activity?"\n\nCURRENT ACTIVITY: "+activity:"");
 const r=await fetch("https://api.openai.com/v1/responses",{method:"POST",headers:{"Authorization":"Bearer "+process.env.OPENAI_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({model:process.env.OPENAI_CHAT_MODEL||"gpt-4.1-mini",instructions,input:message,max_output_tokens:350})});
 const data=await r.json();
 if(!r.ok){const type=data?.error?.type||data?.error?.code||"unknown";console.error("AI response API error",r.status,type);if(r.status===429&&(type==="insufficient_quota"||data?.error?.code==="insufficient_quota"))return res.status(503).json({error:"Buddy's AI service has run out of API credit or reached its billing limit. The app owner must update OpenAI API billing or connect a funded API key in Render."});return res.status(502).json({error:"Buddy couldn't reach its AI service. Please try again in a moment."});}
 const answer=data.output_text||data.output?.flatMap(x=>x.content||[]).find(x=>x.type==="output_text")?.text||"I didn't get a reply that time. Can you try again?";
 if(typeof parentRequestId!=='undefined'&&parentRequestId)await pool.query("UPDATE parent_requests SET status='consumed' WHERE id=$1 AND status='delivered'",[parentRequestId]);
 res.json({reply:answer});
}));
app.post("/api/ai/transcribe",auth,needDatabase,asyncRoute(async(req,res)=>{
 if(!aiReady())return res.status(503).json({error:"Voice transcription needs the OPENAI_API_KEY in the Render API service settings."});
 const audio=String(req.body.audio||"");
 const mime=String(req.body.mimeType||"audio/webm").split(";")[0];
 if(!audio||audio.length>16*1024*1024)return res.status(400).json({error:"The recording is empty or too large. Try a shorter recording."});
 if(!["audio/webm","audio/ogg","audio/mp4","audio/mpeg","audio/wav"].includes(mime))return res.status(400).json({error:"This audio format is not supported."});
 const bytes=Buffer.from(audio,"base64");
 const form=new FormData();
 form.append("file",new Blob([bytes],{type:mime}),"buddy-recording."+({ "audio/webm":"webm","audio/ogg":"ogg","audio/mp4":"m4a","audio/mpeg":"mp3","audio/wav":"wav"}[mime]));
 form.append("model",process.env.OPENAI_TRANSCRIBE_MODEL||"gpt-4o-mini-transcribe");
 const r=await fetch("https://api.openai.com/v1/audio/transcriptions",{method:"POST",headers:{"Authorization":"Bearer "+process.env.OPENAI_API_KEY},body:form});
 const data=await r.json();
 if(!r.ok){const type=data?.error?.type||data?.error?.code||"unknown";console.error("AI transcription API error",r.status,type);if(r.status===429&&(type==="insufficient_quota"||data?.error?.code==="insufficient_quota"))return res.status(503).json({error:"Buddy voice is unavailable because the OpenAI API billing limit or credit balance has been reached. The app owner must update API billing or connect a funded key in Render."});return res.status(502).json({error:"I couldn't understand that recording. Please try again."});}
 res.json({text:String(data.text||"").trim()});
}));

app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:"Something went wrong. Please try again."})});
init().catch(err=>{dbReady=false;console.error("Database startup failed; starting API in degraded mode",err)}).finally(()=>app.listen(PORT,"0.0.0.0",()=>console.log("AI Buddy API listening on "+PORT)));
