import 'dotenv/config';
import express from 'express';
import {enabled as agentStack} from './platform/config.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBreadth, selectRecords } from './data.mjs';
import { createIntradayHandler } from './intraday.mjs';
import { createReverseStudy } from './reverse-study.mjs';
import { createDailyPicks } from './daily-picks.mjs';
import { createShapePool } from './shape-pool.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform=agentStack?await import('./platform/bootstrap.mjs'):null;
const {default:authRouter,protectWrite,requireAuth,requireAdmin,auditUsage}=await import(agentStack?'./platform/auth.mjs':'./auth.mjs');
const researchRouter=platform?.researchRouter||(await import('./research.mjs')).default;
const {default:adminRouter}=await import(agentStack?'./platform/admin.mjs':'./admin.mjs');
const app = express();
const {default:strategiesRouter,strategyBacktest}=await import('./strategies.mjs');
const {default:aiStrategiesRouter,aiBacktest}=await import('./ai-strategies.mjs');
app.disable('x-powered-by');
if(platform)app.use(platform.requests);
app.use(express.json({limit:'512kb'}));
app.use(auditUsage);
app.use('/api/auth',authRouter);
const dailyPicks = createDailyPicks({requireAuth,requireAdmin,protectWrite});
app.use('/api/daily-picks',dailyPicks.router);
app.use('/api/admin',adminRouter);
if(platform)app.use('/api/feedback',(await import('./platform/feedback.mjs')).default);
if(platform){const {billingRouter,billingAdminRouter}=await import('./platform/billing-routes.mjs');app.use('/api/credits',billingRouter);app.use('/api/admin/billing',billingAdminRouter);}
app.use('/api/strategies',strategiesRouter);
app.use('/api/ai-strategies',aiStrategiesRouter);
app.use('/api/knowledge/draft',(await import('./knowledge-drafts.mjs')).default);
app.post('/api/research/backtests',...aiBacktest,...strategyBacktest);
app.use(['/api/research/reverse-study','/api/research/shape-pool'], (err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({error:'请求内容不是有效的 JSON'});
  if (err.type === 'entity.too.large') return res.status(413).json({error:'请求内容过大'});
  if (err.status === 415) return res.status(415).json({error:'不支持的请求编码'});
  next(err);
});
const rateLimit = platform ? (await import('./platform/redis.mjs')).rateLimit : undefined;
app.post('/api/research/reverse-study', protectWrite, requireAuth, createReverseStudy({rateLimit}));
app.post('/api/research/shape-pool', protectWrite, requireAuth, createShapePool({rateLimit}));
// AI 量化实验室：对话（追问/方案）→ 确认 → 生成脚本 → 沙箱执行。鉴权与限流在本路由内部完成，
// 与上面两个研究接口同源；执行前必须存在已确认的脚本方案，界面上不是「点一下就立即执行」。
app.use('/api/research/lab', (await import('./lab.mjs')).createLab({auth:{requireAuth,protectWrite}, limit:rateLimit}));
app.use('/api/research',protectWrite,researchRouter);
if(platform){app.use('/api/knowledge',platform.knowledgeRouter);app.get('/api/ready',platform.readiness);}
else app.use('/api/knowledge',(await import('./knowledge.mjs')).default);
app.get('/api/health', (_req,res) => res.json({status:'ok'}));
app.get('/api/index/csi-all-share', async (_req,res)=>{
  try {
    const payload=await readBreadth(path.join(process.env.DATA_DIR || path.join(root,'data'),'csi-all-share.json'));
    if(!payload.records.length || payload.metadata?.provider !== 'akshare') return res.status(503).json({error:'中证全指行情尚未采集'});
    res.set('Cache-Control','no-store').json(payload);
  } catch {res.status(500).json({error:'中证全指行情读取失败'});}
});
app.get('/api/breadth/intraday', createIntradayHandler());
app.get(['/api/breadth/month','/api/breadth/year'], async (req,res)=>{
  try {
    const period=req.path.endsWith('/year')?'year':'month';
    const payload=await readBreadth(path.join(process.env.DATA_DIR || path.join(root,'data'),`breadth-${period}.json`));
    if(payload.records.length && payload.metadata?.provider !== 'akshare') return res.status(503).json({error:'非 AKShare 数据已禁用，请重新采集'});
    res.set('Cache-Control','no-store').json(payload);
  } catch {res.status(500).json({error:'每日涨跌统计读取失败，未使用测试数据替代'});}
});
app.get('/api/breadth', async (req,res) => {
  const days = req.query.days ?? '30';
  const interval = req.query.interval ?? 'snapshot';
  const year = req.query.year ?? new Intl.DateTimeFormat('en',{timeZone:'Asia/Shanghai',year:'numeric'}).format(new Date());
  if (typeof days !== 'string' || !['7','30','90','all'].includes(days)) return res.status(400).json({error:'无效的记录范围'});
  if (!['snapshot','daily','30','60'].includes(interval) || typeof year !== 'string' || !/^20\d{2}$/.test(year)) return res.status(400).json({error:'无效的粒度或年份'});
  for (const key of ['from','to']) {
    if(req.query[key] !== undefined && (typeof req.query[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(req.query[key]) || !Number.isFinite(Date.parse(req.query[key])))) return res.status(400).json({error:'无效的日期范围'});
  }
  if(req.query.from && req.query.to && req.query.from > req.query.to) return res.status(400).json({error:'开始日期不能晚于结束日期'});
  try {
    const dataDir = process.env.DATA_DIR || path.join(root,'data');
    const filename = interval === 'snapshot' ? 'breadth.json' : `history-${year}-${interval}.json`;
    const payload = await readBreadth(path.join(dataDir,filename));
    const filtered = payload.records.filter(row=>(!req.query.from || row.date >= req.query.from) && (!req.query.to || row.date <= req.query.to));
    if(interval !== 'snapshot') {
      const meta=payload.metadata;
      if (meta && meta.requestedStocks < meta.universeSize) return res.status(503).json({error:'历史统计只有测试样本，完整性校验未通过，已禁止展示'});
      return res.set('Cache-Control','no-store').json({
        records:selectRecords(filtered,days),totalRecords:payload.records.length,filteredRecords:filtered.length,
        source:meta?.source || 'AKShare / 新浪历史行情汇总',sourceUrl:meta?.sourceUrl || 'https://akshare.akfamily.xyz/data/stock/stock.html',
        methodology:meta?.methodology || '历史数据尚未采集。',historyNote:meta?.historyNote || '请先完成历史回补任务。',
        interval,year,coverage:meta ? {
          status:meta.status,universeSize:meta.universeSize,requestedStocks:meta.requestedStocks,successfulStocks:meta.successfulStocks,
          failedStocks:meta.failedStocks.length,emptyStocks:meta.emptyStocks.length,firstTime:meta.firstTime,lastTime:meta.lastTime,
          requestedStart:meta.requestedStart,requestedEnd:meta.requestedEnd,collectedAt:meta.collectedAt
        }:null
      });
    }
    res.set('Cache-Control','no-store').json({
      records:selectRecords(filtered, days), totalRecords:payload.records.length,interval,
      source:'AKShare stock_market_activity_legu / 乐咕乐股',
      sourceUrl:'https://legulegu.com/stockdata/market-activity',
      methodology:'沿用上游全市场上涨、下跌、平盘、停牌分类；交易家数=上涨+下跌+平盘，不含停牌。上游未在此接口明确交易所、ST、新股筛选细则。',
      historyNote:'接口仅返回最新统计；本应用保存每日采集快照。同一天更新一条记录，未采集日期不会补零或生成模拟数据。盘中采集值可能尚未收盘。'
    });
  } catch(error) { console.error(error); res.status(500).json({error:'数据文件读取失败，请检查采集日志与文件格式'}); }
});
app.get('/api/backfill-status', async (_req,res)=>{
  try {res.set('Cache-Control','no-store').json(await readBreadth(path.join(process.env.DATA_DIR || path.join(root,'data'),'backfill-status.json')));}
  catch {res.status(500).json({error:'无法读取回补进度'});}
});
if(platform)app.use(platform.errors);
app.use('/api', (_req,res)=>res.status(404).json({error:'接口不存在'}));
app.use(express.static(path.join(root,'dist')));
app.get('/{*path}', (_req,res)=>res.sendFile(path.join(root,'dist','index.html')));
app.listen(Number(process.env.PORT || 3001),'0.0.0.0',()=>{
  dailyPicks.start();
  console.log('Market breadth: http://localhost:'+(process.env.PORT || 3001));
});
