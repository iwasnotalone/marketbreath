import 'dotenv/config';
import {migrate,pool} from './db.mjs';
try{await migrate();console.log('PostgreSQL schema is ready.');}finally{await pool.end();}
