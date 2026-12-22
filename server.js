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
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes("localhost")?false:{rejectUnauthorized:false},max:5});
const allowed=(process.env.ALLOWED_ORIGINS||"https://ai-buddy-z5kz.onrender.com,http://localhost:5173").split(",").map(x=>x.trim());
app.use(helmet({crossOriginResourcePolicy:{policy:"cross-origin"}}));
app.use(cors({origin(origin,cb){if(!origin||allowed.includes(origin))return cb(null,true);cb(new Error("Origin not allowed"));},credentials:true}));
app.use(express.json({limit:"32kb"}));
app.use(rateLimit({windowMs:15*60*1000,limit:180,standardHeaders:true,legacyHeaders:false}));
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const schema=`
CREATE TABLE IF NOT EXISTS parents(id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS children(id UUID PRIMARY KEY, parent_id UUID REFERENCES parents(id) ON DELETE CASCADE, display_name TEXT NOT NULL, age_band TEXT NOT NULL, buddy_code TEXT UNIQUE NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS game_permissions(child_id UUID REFERENCES children(id) ON DELETE CASCADE, game_key TEXT NOT NULL, approved BOOLEAN NOT NULL DEFAULT false, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(child_id,game_key));
CREATE TABLE IF NOT EXISTS parent_instructions(id UUID PRIMARY KEY, child_id UUID REFERENCES children(id) ON DELETE CASCADE, instruction TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS link_requests(id UUID PRIMARY KEY, child_id UUID REFERENCES children(id) ON DELETE CASCADE, requester_email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT now());
`;
let dbReady=false;
async function init(){await pool.query(schema);dbReady=true;console.log("AI Buddy database ready");}
const auth=(req,res,next)=>{try{const h=req.headers.authorization||"";const token=h.startsWith("Bearer ")?h.slice(7):"";req.user=jwt.verify(token,JWT_SECRET);next()}catch{res.status(401).json({error:"Please sign in again."})}};
const isParent=(req,res,next)=>req.user.role==="parent"?next():res.status(403).json({error:"Parent permission required."});
app.get("/health",asyncRoute(async(req,res)=>{await pool.query("SELECT 1");res.json({ok:true,database:dbReady,service:"AI Buddy API"})}));
app.post("/api/auth/register",asyncRoute(async(req,res)=>{const email=String(req.body.email||"").trim().toLowerCase(),password=String(req.body.password||"");if(!/^\S+@\S+\.\S+$/.test(email)||password.length<10)return res.status(400).json({error:"Use a valid email and a password with at least 10 characters."});const id=crypto.randomUUID(),hash=await bcrypt.hash(password,12);try{await pool.query("INSERT INTO parents(id,email,password_hash) VALUES($1,$2,$3)",[id,email,hash])}catch(e){if(e.code==="23505")return res.status(409).json({error:"An account with that email already exists."});throw e}const token=jwt.sign({sub:id,role:"parent"},JWT_SECRET,{expiresIn:"7d"});res.status(201).json({token,parent:{id,email}})}));
app.post("/api/auth/login",asyncRoute(async(req,res)=>{const email=String(req.body.email||"").trim().toLowerCase(),password=String(req.body.password||"");const q=await pool.query("SELECT id,email,password_hash FROM parents WHERE email=$1",[email]);if(!q.rowCount||!await bcrypt.compare(password,q.rows[0].password_hash))return res.status(401).json({error:"Email or password is incorrect."});const p=q.rows[0],token=jwt.sign({sub:p.id,role:"parent"},JWT_SECRET,{expiresIn:"7d"});res.json({token,parent:{id:p.id,email:p.email}})}));
app.post("/api/children",auth,isParent,asyncRoute(async(req,res)=>{const name=String(req.body.name||"").trim().slice(0,50),ageBand=String(req.body.ageBand||"");if(!name||!["under13","13to17","adult"].includes(ageBand))return res.status(400).json({error:"Enter a name and choose an age group."});let code;for(let i=0;i<8;i++){code=String(100000+crypto.randomInt(0,900000));try{const id=crypto.randomUUID();const child=await pool.query("INSERT INTO children(id,parent_id,display_name,age_band,buddy_code) VALUES($1,$2,$3,$4,$5) RETURNING id,display_name,age_band,buddy_code",[id,req.user.sub,name,ageBand,code]);for(const game of ["brain-puzzles","creative-studio","dino-discovery","music-games"])await pool.query("INSERT INTO game_permissions(child_id,game_key,approved) VALUES($1,$2,false)",[id,game]);return res.status(201).json({child:child.rows[0]})}catch(e){if(e.code!=="23505")throw e}}res.status(500).json({error:"Could not create a Buddy profile. Try again."})}));
app.get("/api/children",auth,isParent,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT id,display_name,age_band,buddy_code FROM children WHERE parent_id=$1 ORDER BY created_at",[req.user.sub]);res.json({children:q.rows})}));
app.get("/api/children/:id/permissions",auth,isParent,asyncRoute(async(req,res)=>{const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const q=await pool.query("SELECT game_key,approved FROM game_permissions WHERE child_id=$1 ORDER BY game_key",[req.params.id]);res.json({permissions:q.rows})}));
app.put("/api/children/:id/permissions/:game",auth,isParent,asyncRoute(async(req,res)=>{const allowedGames=["brain-puzzles","creative-studio","dino-discovery","music-games"];if(!allowedGames.includes(req.params.game))return res.status(400).json({error:"Unknown game."});const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const approved=req.body.approved===true;await pool.query("INSERT INTO game_permissions(child_id,game_key,approved) VALUES($1,$2,$3) ON CONFLICT(child_id,game_key) DO UPDATE SET approved=EXCLUDED.approved,updated_at=now()",[req.params.id,req.params.game,approved]);res.json({game:req.params.game,approved})}));
app.post("/api/children/:id/instructions",auth,isParent,asyncRoute(async(req,res)=>{const instruction=String(req.body.instruction||"").trim().slice(0,1000);if(!instruction)return res.status(400).json({error:"Write a parent instruction first."});const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);await pool.query("UPDATE parent_instructions SET active=false WHERE child_id=$1",[req.params.id]);const q=await pool.query("INSERT INTO parent_instructions(id,child_id,instruction) VALUES($1,$2,$3) RETURNING id,instruction,created_at",[crypto.randomUUID(),req.params.id,instruction]);res.status(201).json({instruction:q.rows[0]})}));
app.get("/api/children/:id/instructions",auth,isParent,asyncRoute(async(req,res)=>{const owned=await pool.query("SELECT id FROM children WHERE id=$1 AND parent_id=$2",[req.params.id,req.user.sub]);if(!owned.rowCount)return res.sendStatus(404);const q=await pool.query("SELECT id,instruction,created_at FROM parent_instructions WHERE child_id=$1 AND active=true ORDER BY created_at DESC LIMIT 1",[req.params.id]);res.json({instruction:q.rows[0]||null})}));
app.get("/api/child/lookup/:code",asyncRoute(async(req,res)=>{const code=String(req.params.code||"");const q=await pool.query("SELECT id,display_name,age_band FROM children WHERE buddy_code=$1",[code]);if(!q.rowCount)return res.sendStatus(404);res.json({child:q.rows[0]})}));

const childAuth=(req,res,next)=>{try{const h=req.headers.authorization||"";const token=h.startsWith("Bearer ")?h.slice(7):"";req.user=jwt.verify(token,JWT_SECRET);if(req.user.role!=="child")return res.sendStatus(403);next()}catch{res.status(401).json({error:"Enter your Buddy code again."})}};
app.post("/api/child/session",asyncRoute(async(req,res)=>{const code=String(req.body.code||"").trim();const q=await pool.query("SELECT id,display_name,age_band FROM children WHERE buddy_code=$1",[code]);if(!q.rowCount)return res.status(404).json({error:"That Buddy number was not found. Ask your parent to check it."});const child=q.rows[0],token=jwt.sign({sub:child.id,role:"child"},JWT_SECRET,{expiresIn:"30d"});res.json({token,child})}));
app.get("/api/child/permissions",childAuth,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT game_key,approved FROM game_permissions WHERE child_id=$1",[req.user.sub]);res.json({permissions:q.rows})}));
app.get("/api/child/instruction",childAuth,asyncRoute(async(req,res)=>{const q=await pool.query("SELECT instruction FROM parent_instructions WHERE child_id=$1 AND active=true ORDER BY created_at DESC LIMIT 1",[req.user.sub]);res.json({instruction:q.rows[0]?.instruction||null})}));
app.post("/api/child/ask-parent",childAuth,asyncRoute(async(req,res)=>{const request=String(req.body.request||"").trim().slice(0,500);if(!request)return res.status(400).json({error:"Tell Buddy what you want to ask."});const q=await pool.query("SELECT parent_id FROM children WHERE id=$1",[req.user.sub]);if(!q.rowCount)return res.sendStatus(404);res.status(202).json({status:"pending",message:"Your request has been saved for the parent to review."})}));

app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:"Something went wrong. Please try again."})});
init().then(()=>app.listen(PORT,"0.0.0.0",()=>console.log("AI Buddy API listening on "+PORT))).catch(err=>{console.error("Database startup failed",err);process.exit(1)});
