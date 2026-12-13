import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {pool} from './db.mjs';
import {requireAuth,protectWrite} from './auth.mjs';
import {rateLimit} from './redis.mjs';
import {AppError} from './config.mjs';
const router=Router();router.use(requireAuth,protectWrite);
router.post('/',async(req,res)=>{
  const {content}=z.object({content:z.string().trim().min(1,'请填写反馈内容').max(2000,'反馈内容最多 2000 字')}).parse(req.body);
  if(!await rateLimit('feedback:'+req.user.id,5,600))throw new AppError('反馈提交较频繁，请稍后再试',429);
  const result=await pool.query('INSERT INTO user_feedback(id,owner_id,content) VALUES($1,$2,$3) RETURNING id,content,created_at',[randomUUID(),req.user.id,content]);
  res.status(201).json(result.rows[0]);
});
export default router;
