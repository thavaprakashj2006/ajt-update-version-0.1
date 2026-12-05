import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import path from 'path';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';
import { connectDB } from './config/db.js';
import { query } from './config/db.js';
import authRoutes from './routes/auth.js';
import mediaRoutes from './routes/media.js';
import libraryRoutes from './routes/library.js';
import adminRoutes from './routes/admin.js';
import youtubeRoutes from './routes/youtube.js';
import recommendRoutes from './routes/recommend.js';
import imageRoutes from './routes/images.js';
import aiRoutes from './routes/ai.js';

const app=express();
app.set('trust proxy',Number(process.env.TRUST_PROXY)||1); // deployed behind Netlify + Render: set TRUST_PROXY=2
const __dirname=path.dirname(fileURLToPath(import.meta.url));
app.use(helmet({crossOriginResourcePolicy:{policy:'cross-origin'}}));
app.use(cors({origin:process.env.CLIENT_ORIGIN||'http://localhost:5173',credentials:true}));
app.use(express.json({limit:'2mb'}));
app.use(cookieParser());
app.use(morgan('dev'));
app.use('/uploads',express.static(path.resolve(process.cwd(),process.env.UPLOAD_DIR||'uploads'),{acceptRanges:true}));
app.get('/api/health',(req,res)=>res.json({ok:true}));
app.use('/api/auth',authRoutes);
app.use('/api/youtube',youtubeRoutes);
app.use('/api/recommendations',recommendRoutes);
app.use('/api/images',imageRoutes);
app.use('/api/ai',aiRoutes);
app.use('/api',mediaRoutes);
app.use('/api',libraryRoutes);
app.use('/api/admin',adminRoutes);
app.use((err,req,res,next)=>{
  console.error(err);
  // Postgres errors: never leak SQL details to the client
  if(typeof err.code==='string'&&err.severity) return res.status(err.code.startsWith('22')?400:500).json({message:err.code.startsWith('22')?'Invalid request':'Server error'});
  res.status(err.status||400).json({message:err.message||'Request failed'});
});

async function seedAdmin(){
  const username=process.env.ADMIN_USERNAME, password=process.env.ADMIN_PASSWORD;
  if(!username||!password) throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD must be set in .env');
  const u=username.trim();
  const admins=(await query("select username,password_hash from users where role='admin' order by created_at")).rows;
  if(!admins.length){
    const passwordHash=await bcrypt.hash(password,12);
    await query("insert into users (username,email,password_hash,role) values ($1,$2,$3,'admin')",[u,u.toLowerCase(),passwordHash]);
    console.log('Initial admin account created from environment credentials');
  }else{
    // .env is only used when no admin exists yet, so tell the owner when it no longer matches the database
    const same=admins.find(a=>a.username===u);
    if(!same) console.warn(`WARNING: ADMIN_USERNAME in .env ("${u}") is not the admin saved in the database ("${admins[0].username}"). Log in with "${admins[0].username}", or run: npm run admin:reset`);
    else if(!(await bcrypt.compare(password,same.password_hash))) console.warn(`WARNING: ADMIN_PASSWORD in .env does not match the saved password of admin "${u}" (.env is only used the first time). To apply it, run: npm run admin:reset`);
    else console.log(`Admin login ready: ${u}`);
  }
}
const port=process.env.PORT||5000;
connectDB().then(seedAdmin).then(()=>app.listen(port,()=>console.log(`API listening on ${port}`))).catch(e=>{console.error(e);process.exit(1)});
