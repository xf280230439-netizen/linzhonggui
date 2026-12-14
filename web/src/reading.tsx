import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@radix-ui/themes'
import type { LocalStudyDatabase } from './sqlite'
import type { LocalRecord } from './types'
import { nextReviewAt } from './review'
import { newRound, shuffled } from './quiz-progress'

type Lesson = {title:string; refs:string[]; question:string; options:string[]; check:string; choices:string[]; answer:number; lessonNote:string}
type Anchor = {ref:string; snippet:string; page:number; paragraph:number}
type Course = Lesson & { uid:string; label:string; day:string; chart_id:string }

export function courses(db:LocalStudyDatabase):Course[] {
  if (!db.value("SELECT name FROM sqlite_master WHERE type='table' AND name='reading_lessons'")) return []
  return db.query<{uid:string;label:string;day:string;spec:string;chart_id:string}>(`SELECT l.case_uid uid,c.printed_label label,h.day_pillar day,h.chart_id,l.spec
    FROM reading_lessons l JOIN cases c USING(case_uid) JOIN charts h USING(case_uid)
    WHERE h.chart_index=1 AND l.source_sha256=(SELECT value FROM metadata WHERE key='source_sha256') ORDER BY l.position`)
    .map(({spec,...row})=>({...row,...JSON.parse(spec)}))
}
function anchor(db:LocalStudyDatabase, uid:string, ref:string) {
  if (!db.value("SELECT name FROM sqlite_master WHERE type='table' AND name='reading_anchors'")) return
  return db.query<Anchor>('SELECT * FROM reading_anchors WHERE case_uid=? AND ref=?',[uid,ref])[0]
}

function locate(text:string, excerpt:string) {
  let norm=''
  const offsets:number[]=[]
  for(let i=0;i<text.length;i++){
    const s=text[i].normalize('NFKC').replace(/\s/g,'')
    for(let j=0;j<s.length;j++) offsets.push(i)
    norm+=s
  }
  const word=excerpt.normalize('NFKC').replace(/\s/g,'')
  const pos=norm.indexOf(word)
  if (!word || pos<0 || pos!==norm.lastIndexOf(word)) return
  return [offsets[pos], offsets[pos+word.length-1]+1]
}

export function AnchoredText({db,uid,text,refId}:{db:LocalStudyDatabase;uid:string;text:string;refId:string}) {
  const item=anchor(db,uid,refId)
  const range=item && locate(text,item.snippet)
  useEffect(()=>{
    const timer=requestAnimationFrame(()=>document.querySelector('.source-hit')?.scrollIntoView({block:'center'}))
    return ()=>cancelAnimationFrame(timer)
  },[refId,uid])
  return <section className="source-text">
    <div><p className="eyebrow">案例原文</p><h2>{range && item ? `第 ${item.page} 页 · 段 ${item.paragraph}` : '定位待核对'}</h2></div>
    <div className="prose">{range ? <>{text.slice(0,range[0])}<mark className="source-hit">{text.slice(...range)}</mark>{text.slice(range[1])}</> : text}</div>
  </section>
}

export function ReadingIndex({db,records}:{db:LocalStudyDatabase;records:LocalRecord[]}) {
  const list=courses(db)
  return <section className="section-block">
    <div className="section-heading"><h2>每天读懂一例</h2><span>认盘 · 选依据 · 对反馈</span></div>
    {!list.length && <p>当前资料库未附引导课。请从设置载入新版 db/zhou.sqlite，原学习记录会保留。</p>}
    <div className="reading-index">{list.map(c=>{
      const r=records.find(x=>x.id==='lesson:'+c.uid)
      const due=r?.nextReviewAt && Date.parse(r.nextReviewAt)<=Date.now()
      return <a key={c.uid} href={'#/lesson/'+c.uid}><small>{c.label}</small><strong>{c.title}</strong><span>{due?'到期复习':r?.completed?'已读':r?'继续':'开始'}</span></a>
    })}</div>
  </section>
}

export function Reading({db,uid,records,chart,onSave,dueStart}:{dueStart:boolean;db:LocalStudyDatabase;uid:string;records:LocalRecord[];chart:ReactNode;onSave:(rec:LocalRecord)=>Promise<void>}) {
  const c=courses(db).find(i=>i.uid===uid)
  const id='lesson:'+uid
  const old=records.find(r=>r.id===id)
  const [startNow]=useState(()=>Boolean(dueStart && old?.completed && old.nextReviewAt && Date.parse(old.nextReviewAt)<=Date.now()))
  const [round,setRound]=useState(()=>startNow?newRound():old?.optionSeed || newRound())
  const [answers,setAnswers]=useState<Record<string,string>>(()=>startNow?{}:JSON.parse(old?.body || '{}'))
  const [hint,setHint]=useState(false)
  const [writing,setWriting]=useState(false)
  const [reading,setReading]=useState(!startNow && Boolean(old?.revealed))

  if(!c) return <p>未找到本课，请在设置中载入新版学习库。</p>
  const [context,claim,why,feedback,analysis]=c.refs.map(r=>anchor(db,uid,r))
  if (!context || !claim || !why || !feedback || !analysis) return <p>原文定位待核对。</p>
  function excerpt(item:Anchor,label:string) {
    return <blockquote>{item.snippet}<footer>{label} · 第 {item.page} 页 · 段 {item.paragraph}</footer></blockquote>
  }
  const questions=[
    {key:'chart',prompt:'第一盘的日支是什么？',options:[...new Set([c.day[1],...'午寅丑未辰申巳'])].slice(0,4),answer:c.day[1]},
    {key:'claim',prompt:c.question,options:c.options,answer:c.options[0]},
    {key:'feedback',prompt:c.check,options:c.choices,answer:c.choices[c.answer]},
  ]
  const reviewing=startNow || Boolean(old?.focusIds?.length)
  const active=reviewing ? questions.slice(-1) : questions
  const done=active.every(q=>answers[q.key])
  const due=done && old?.nextReviewAt && Date.parse(old.nextReviewAt)<=Date.now()
  async function save(next:Record<string,string>, key?:string, follow=reading, restart=false) {
    const at=new Date().toISOString()
    const current=questions.find(q=>q.key===key)
    const attempts=old?.attempts || []
    const completed=!restart && active.every(q=>next[q.key])
    const seed=restart?newRound():round
    if(restart) setRound(seed)
    setWriting(true)
    setAnswers(next)
    setReading(follow)
    try { await onSave({id,kind:'lesson',caseUid:uid,chartId:c!.chart_id,body:JSON.stringify(next),updatedAt:at,
      optionSeed:seed,revision:1,completed,revealed:follow,focusIds:restart || reviewing ? ['feedback']:[],
      attempts:current?[...attempts,{question:current.key,answer:next[current.key],at,round,correct:next[current.key]===current.answer}]:attempts,
      nextReviewAt:completed?nextReviewAt(reviewing && next.feedback===questions[2].answer?3:1):undefined}) } finally {setWriting(false)}
  }
  const back='#/training/reading'
  const original=(ref:string)=>'#/case/'+uid+'/lesson-'+ref
  return <div className="page-stack guided">
    <div className="case-sticky-tools"><a href={back}>‹ 引导课</a><span>{c.label}　{reviewing?'隔日复习':reading?'跟读':'自主练习'}</span></div>
    <header><p className="eyebrow">{active.filter(q=>answers[q.key]).length} / {active.length}　步</p><h1>{c.title}</h1></header>
    {due && <Button onClick={()=>save({},undefined,false,true)}>到期复习 · 只重练反馈题</Button>}
    {!reviewing && chart}
    {active.map((q,i)=>{
      if(i && !answers[active[i-1].key]) return null
      const selected=answers[q.key]
      const correct=selected===q.answer
      return <section key={q.key} className="section-block lesson-step">
        <p className="eyebrow">{['看盘','选依据','对反馈'][questions.indexOf(q)]}</p>
        {q.key==='claim' && <>{excerpt(context,'原文')}{context.ref!==claim.ref && excerpt(claim,'判断')}</>}
        {q.key==='feedback' && (!reviewing || selected) && excerpt(feedback,'对照材料')}
        <h2>{q.prompt}</h2>
        <div className="quiz-options">{shuffled(q.options,round+q.key).map(item=>
          <button key={item} disabled={writing || !!selected} className={selected ? item===q.answer?'correct':selected===item?'wrong':'':''} onClick={()=>save({...answers,[q.key]:item},q.key)}>{item}</button>)}</div>
        {q.key==='chart' && !selected && <Button variant="ghost" onClick={()=>setHint(true)}>{hint?'看日柱的第二个字':'给我一点提示'}</Button>}
        {selected && <p className="lesson-result">{correct?'答对了。':'再对照一下，答案是「'+q.answer+'」。'}{q.key==='chart'?'日柱为'+c.day+'，第二个字是日支。':q.key==='feedback'?c.lessonNote:''}</p>}
        {selected && q.key==='claim' && excerpt(why,'核对依据')}
      </section>
    })}
    {done && !writing && <section className="section-block"><h2>回看师傅的思路</h2>
      {excerpt(analysis,'原书对照')}<p>{old?.nextReviewAt && '下次复习：'+new Date(old.nextReviewAt).toLocaleDateString('zh-CN')}</p>
      <div className="button-row"><a href={original(feedback.ref)}>定位反馈</a><a href={original(analysis.ref)}>定位原文依据</a><a href={back}>换一例</a></div>
    </section>}
    {!done && <Button disabled={writing} variant="ghost" onClick={async()=>{await save(answers,undefined,true);location.hash=original(context.ref)}}>先读完整原文，记为跟读</Button>}
  </div>
}
