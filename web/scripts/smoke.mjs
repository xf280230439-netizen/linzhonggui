import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from 'playwright-core'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const viteCli = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url))
const port = 4183
const base = `http://127.0.0.1:${port}/`

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function waitForServer(process) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (process.exitCode !== null) throw new Error(`预览服务提前退出，代码 ${process.exitCode}`)
    try {
      const response = await fetch(base)
      if (response.ok) return
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('等待本地预览服务超时。')
}

async function putRecord(page, record) {
  await page.evaluate((nextRecord) => new Promise((resolve, reject) => {
    const request = indexedDB.open('zhou-study-local', 1)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('records', 'readwrite')
      transaction.objectStore('records').put(nextRecord)
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => reject(transaction.error)
    }
    request.onerror = () => reject(request.error)
  }), record)
}

async function waitForRecord(page, id) {
  await page.waitForFunction((recordId) => new Promise((resolve) => {
    const request = indexedDB.open('zhou-study-local', 1)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('records', 'readonly')
      const getRequest = transaction.objectStore('records').get(recordId)
      getRequest.onsuccess = () => { db.close(); resolve(Boolean(getRequest.result)) }
      getRequest.onerror = () => { db.close(); resolve(false) }
    }
    request.onerror = () => resolve(false)
  }), id)
}

const preview = spawn(process.execPath, [viteCli, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: projectRoot,
  stdio: 'ignore',
})

let browser
try {
  await waitForServer(preview)
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`) })
  page.on('pageerror', (error) => errors.push(`page: ${error.message}`))

  await page.goto(base)
  await page.locator('.app-shell').waitFor({ timeout: 30_000 })

  await page.goto(`${base}#/case/Z001`)
  await page.locator('.chart-foundations').waitFor()
  assert(await page.locator('.chart-foundations').count() === 1, '普通案例应显示基础拆解。')
  assert(await page.locator('.chart-relations').count() === 1, '普通案例应显示关系提示。')
  assert(await page.locator('.pillars.dense .pillar-facts').count() === 4, '普通案例四柱应显示每柱十神、藏干、纳音和神煞。')
  assert(await page.locator('.case-sticky-tools').count() === 1, '案例返回操作应保持吸顶可用。')
  const note = page.locator('.case-note-dock textarea')
  await note.fill('smoke floating note')
  await waitForRecord(page, 'case:Z001')

  await page.goto(`${base}#/training/basics/hidden`)
  await page.locator('.foundation-quiz-question').waitFor()
  assert(await page.locator('.relation-options button').count() === 4, '基础选择题应提供四个选项。')
  await page.locator('.relation-options button').first().click()
  await page.locator('.relation-explanation').waitFor()
  await waitForRecord(page, 'foundation:quiz')
  await page.reload()
  await page.locator('.foundation-quiz-session > header strong').waitFor()
  assert((await page.locator('.foundation-quiz-session > header strong').innerText()).includes('1 / 12'), '基础选择题刷新后应续接下一道未答题。')

  await page.goto(`${base}#/cases`)
  await page.locator('.smart-search-row input').fill('婚姻')
  await page.locator('.filter-disclosure summary').click()
  await page.locator('.filter-group').first().getByRole('button', { name: '甲', exact: true }).click()
  const filteredCount = await page.locator('.case-card').count()
  assert(filteredCount > 0, '组合检索应存在测试案例。')
  await page.locator('.case-card').first().click()
  await page.locator('.case-hero').waitFor()
  await page.locator('.case-sticky-tools .back-button').click()
  await page.locator('.smart-search-row input').waitFor()
  assert(await page.locator('.smart-search-row input').inputValue() === '婚姻', '从案例返回后应恢复自然条件。')
  assert(await page.locator('.filter-disclosure[open]').count()===1, '返回后筛选面板应保持展开')
  assert(await page.locator('.filter-group').first().getByRole('button', { name: '甲', exact: true }).getAttribute('class') === 'active', '从案例返回后应恢复结构化筛选。')

  await page.goto(`${base}#/training-card/Z001`)
  await page.locator('.chart-board').waitFor()
  assert(await page.locator('.chart-foundations,.chart-relations').count() === 0, '深度训练不应事前显示提示。')

  const caseReview = { id: 'case:Z002', kind: 'case', caseUid: 'Z002', body: 'review note', completed: true, updatedAt: new Date().toISOString() }
  await putRecord(page, { ...caseReview, nextReviewAt: '2026-01-01T00:00:00.000Z' })
  await page.reload()
  await page.locator('.app-shell').waitFor()
  await page.goto(base)
  await page.locator('.hero-panel button').first().click()
  await page.locator('.chart-board').waitFor()
  assert(new URL(page.url()).hash.startsWith('#/practice/Z002/review-'), '到期复习应进入独立练习而不是直接看原文。')
  assert(await page.locator('.chart-foundations,.chart-relations').count() === 0, '到期复习在揭示前不应显示提示。')
  await putRecord(page, { ...caseReview, nextReviewAt: '2099-01-01T00:00:00.000Z' })

  const recordBase = {
    revision: 2, id: 'quiz:Z001', kind: 'quiz', caseUid: 'Z001', completed: true, updatedAt: new Date().toISOString() }
  await putRecord(page, {
    ...recordBase,
    body: JSON.stringify({ 'day-stem': 'old', 'hidden-stems': 'old', nayin: 'old', method: 'old' }),
    quizScore: 4,
    quizTotal: 4,
  })
  await page.reload()
  await page.locator('.app-shell').waitFor()
  await page.goto(`${base}#/training/quiz`)
  const firstRow = page.locator('.list-row').first()
  await firstRow.waitFor()
  assert((await firstRow.innerText()).includes('4/5'), '旧四题记录应显示当前进度 4/5。')
  assert(await firstRow.locator('.row-index.complete').count() === 0, '旧四题记录不应误标为完成。')

  await putRecord(page, {
    ...recordBase,
    body: JSON.stringify({ 'day-stem': 'wrong', 'hidden-stems': 'wrong', nayin: 'wrong', 'chart-relation': 'wrong', method: 'wrong' }),
    quizScore: 0,
    quizTotal: 5,
  })
  await page.reload()
  await page.locator('.app-shell').waitFor()
  await page.goto(base)
  await page.locator('.hero-panel').waitFor()
  await page.locator('.hero-panel button').first().click()
  await page.locator('.quiz-question').first().waitFor()
  assert(new URL(page.url()).hash === '#/quiz/Z001/wrong', '今日学习应在新案例前优先处理错题。')
  await page.goto(`${base}#/training/quiz`)
  await page.locator('.quiz-diagnostics').waitFor()
  await page.locator('.quiz-scope-tabs button').nth(2).click()
  await page.locator('.list-row').first().click()
  await page.locator('.quiz-question').first().waitFor()
  assert(new URL(page.url()).hash === '#/quiz/Z001/wrong', '待复习应直接进入错题重做。')
  assert(await page.locator('.quiz-question').count() === 5, '五个错项应只显示五道错题。')
  assert(await page.locator('.chart-foundations,.chart-relations').count() === 0, '错题重做不应显示答案提示。')

  await page.goto(base)
  await page.locator('.app-shell').waitFor()
  await page.locator('button[aria-label="打开设置"]').click()
  const settings = page.locator('[role="dialog"]')
  await settings.waitFor()
  await settings.getByRole('button', { name: '暗色' }).click()
  assert((await page.locator('[data-is-root-theme="true"]').getAttribute('class')).includes('theme-dark'), '暗色主题应立即生效。')
  await settings.getByRole('button', { name: '明亮' }).click()
  assert((await page.locator('[data-is-root-theme="true"]').getAttribute('class')).includes('theme-light'), '明亮主题应立即生效。')
  await settings.getByRole('button', { name: '护眼' }).click()
  assert((await page.locator('[data-is-root-theme="true"]').getAttribute('class')).includes('theme-sepia'), '护眼主题应立即生效。')
  const backupInput = settings.locator('input[accept*="json"]')
  await backupInput.setInputFiles({
    name: 'legacy-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      format: 'zhou-study-notes',
      records: [{ id: 'practice:backup-smoke', kind: 'practice', caseUid: 'Z003', body: 'smoke', completed: false, updatedAt: new Date().toISOString() }],
    })),
  })
  await settings.getByRole('button', { name: '仅导入新增' }).click()
  await page.waitForFunction(() => document.querySelector('.inline-message')?.textContent?.includes('已导入 1 条'))
  const downloadPromise = page.waitForEvent('download')
  await settings.getByRole('button', { name: '导出备份' }).click()
  const download = await downloadPromise
  assert(download.suggestedFilename().startsWith('linzhonggui-学习记录-'), '备份文件名应使用 linzhonggui。')
  const downloadPath = await download.path()
  assert(downloadPath, '备份下载应生成本地文件。')
  const exported = JSON.parse(await readFile(downloadPath, 'utf8'))
  assert(exported.format === 'linzhonggui-notes', '新备份应使用 linzhonggui 格式标识。')
  assert(exported.records.some((record) => record.id === 'practice:backup-smoke'), '导入记录应能再次完整导出。')
  await backupInput.setInputFiles({
    name: 'broken-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'linzhonggui-notes', records: [{ id: 'broken', caseUid: 'Z003', body: 'smoke', updatedAt: new Date().toISOString() }] })),
  })
  await page.waitForFunction(() => document.querySelector('.inline-message')?.textContent?.includes('kind 无效'))
  await settings.getByRole('button', { name: '完成' }).click()

  await page.goto(base + '#/quiz/Z037')
  await page.locator('.quiz-options button').first().click()
  await waitForRecord(page, 'quiz:Z037')
  await page.reload()
  await page.locator('.quiz-question.answered').waitFor()
  assert(await page.locator('.quiz-question.answered').count() === 1, '中途续答失败')
  await page.goto(base + '#/case/Z037')
  const editor = page.locator('.case-note-dock textarea')
  await editor.waitFor()
  const openSettings = () => page.getByRole('button', { name:'打开设置' }).click()
  const upload = async (records) => backupInput.setInputFiles({name:'note.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({format:'linzhonggui-notes',version:1,records}))})
  const empty = { id:'case:Z037',kind:'case',caseUid:'Z037',body:'',updatedAt:new Date().toISOString(),nextReviewAt:'2099-01-01T00:00:00Z' }
  await openSettings()
  await upload([empty])
  await settings.getByText('仅导入新增').click()
  await settings.getByText(/已导入 1 条/).waitFor()
  const roundTrip = page.waitForEvent('download')
  await settings.getByText('导出备份').click()
  await backupInput.setInputFiles(await (await roundTrip).path())
  await settings.getByText(/冲突 0 条/).waitFor()
  await upload([{...empty,body:'导入新笔记'}])
  await settings.getByText('用备份替换冲突项').click()
  await settings.getByText(/已导入 1 条/).waitFor()
  await page.waitForTimeout(2100)
  await page.reload()
  await editor.waitFor()
  assert(await editor.inputValue() === '导入新笔记','导入后旧编辑器覆盖了新笔记')
  await openSettings()
  page.once('dialog',dialog=>dialog.accept())
  await settings.getByText('撤回上次导入').click()
  await settings.getByText(/已恢复到上次/).waitFor()
  await page.keyboard.press('Escape')
  await editor.waitFor()
  assert(await editor.inputValue() === '', '恢复快照未同步到编辑器')
  await openSettings()
  const fileInput = settings.locator('input[type=file]').first()
  page.once('dialog',dialog=>dialog.accept())
  await fileInput.setInputFiles({name:'broken.sqlite',mimeType:'application/octet-stream',buffer:Buffer.from('bad')})
  await page.waitForFunction(()=>document.querySelector('.app-shell'))
  await page.reload()
  await editor.waitFor()
  console.log('PASS  quiz draft, blank note, real backup round trip, conflict, undo and failed database switch')

  for(const uid of ['Z023','Z037','Z059']){
    await page.goto(base+'#/lesson/'+uid)
    for(let i=0;i<3;i++) await page.locator('.lesson-step').nth(i).locator('.quiz-options button').first().click()
    await page.getByText('定位反馈').click()
    await page.locator('.source-hit').waitFor()
    await page.locator('.case-sticky-tools .back-button').click()
    await page.getByText('定位原文依据').waitFor()
  }
  const lesson = {id:'lesson:Z023',kind:'lesson',caseUid:'Z023',revision:1,body:JSON.stringify({feedback:'prior'}),completed:true,nextReviewAt:'2025-01-01T00:00:00Z',updatedAt:new Date().toISOString()}
  await putRecord(page,lesson)
  await page.reload()
  await page.locator('.app-shell').waitFor()
  await page.goto(base+'#/lesson/Z023/review')
  await page.locator('.lesson-step').waitFor()
  assert(await page.locator('.lesson-step').count()===1 && !await page.locator('.guided blockquote').count(),'隔日只练反馈，作答前不泄露原文')
  await page.locator('.lesson-step .quiz-options button').first().click()
  await page.getByText('定位反馈').waitFor()
  for(const width of [360,390,430]){
    await page.setViewportSize({width,height:844})
    await page.goto(base+'#/case/Z111')
    await page.locator('.chart-switch button').nth(1).click()
    assert(await page.locator('.pillars.dense').evaluate(e=>e.scrollWidth<=e.clientWidth && e.children.length===4),'四柱应同屏显示')
  }
  await page.setViewportSize({width:1280,height:900})
  console.log('PASS  guided readings, feedback anchors, chart switching, 360/390/430px')
  await page.goto(base+'#/training/workflows/marriage')
  await page.locator('.workflow-evidence button').first().waitFor()
  assert(await page.locator('.workflow-evidence button').count()===13, '本地专题引用应完整')
  const routeChecks = [
    ['#/home', '.hero-panel'],
    ['#/training/quiz', '.quiz-catalog'],
    ['#/training/basics', '.foundation-quiz-library'],
    ['#/training/basics/nayin', '.foundation-quiz-session'],
    ['#/training/foundations', '.foundation-stack'],
    ['#/training/workflows/marriage', '.workflow-reference'],
    ['#/training/advanced', '.advanced-training'],
    ['#/cases', '.search-page'],
    ['#/library', '.library-page'],
    ['#/rules', '.family-section'],
    ['#/rule/R001', '.rule-hero'],
    ['#/case/Z001', '.case-hero'],
    ['#/quiz/Z001', '.quiz-page'],
    ['#/training-card/Z001', '.detail-page'],
    ['#/practice/Z001/smoke-route', '.blind-banner'],
    ['#/blind/R001/Z007', '.blind-banner'],
  ]
  for (const [hash, selector] of routeChecks) {
    await page.goto(`${base}${hash}`)
    const content = page.locator(selector)
    await content.first().waitFor()
    assert((await content.first().innerText()).trim().length > 10, `${hash} 应渲染有效内容。`)
    assert(await page.locator('.empty-state').count() === 0, `${hash} 不应进入未找到状态。`)
  }

  await page.goto(base+'#/cases')
  const search=page.locator('#smart-search')
  await page.getByText('清除全部条件').click()
  // Use local fixtures; never embed a person's four pillars in the published repository.
  const sqlite=new DatabaseSync(fileURLToPath(new URL('../../db/zhou.sqlite',import.meta.url)),{readOnly:true})
  const pillars = (uid,index)=>Object.values(sqlite.prepare('SELECT year_pillar,month_pillar,day_pillar,hour_pillar FROM charts WHERE case_uid=? AND chart_index=?').get(uid,index))
  const firstChart=pillars('Z001',1).join(' ')
  const secondChart=pillars('Z111',2).join('')
  sqlite.close()
  for(const [term,count] of [[firstChart,1],['三合',7],['六合',57],['合局',60],['已核实失误',1],[secondChart,1]]){
    await search.fill(term)
    await page.waitForFunction(n=>document.querySelectorAll('.case-card').length===n,count)
  }
  await page.locator('.case-card').click()
  await page.locator('.chart-switch [aria-pressed=true]').waitFor()
  assert((await page.locator('.chart-switch [aria-pressed=true]').innerText()).includes('第 2 盘'),'匹配应定位到第二盘')
  await openSettings()
  await settings.locator('input[type=checkbox]').check()
  await page.keyboard.press('Escape')
  await page.goto(base+'#/cases')
  await search.fill('')
  await page.waitForFunction(()=>document.querySelectorAll('.case-card').length===107)
  await page.goto(base+'#/case/Z007')
  await page.locator('.protected-notice').waitFor()
  await page.goto(base+'#/blind/R001/Z007')
  await page.getByLabel('首次判断').fill('资料不足')
  await page.getByText('锁定初判').click()
  await page.getByText('揭示原文').click()
  await page.getByLabel('核对依据').waitFor()
  await page.reload()
  await page.getByLabel('首次判断').waitFor()
  assert(await page.getByLabel('首次判断').isEditable()===false,'揭示后不允许修改首答')
  await page.locator('.blind-entry select').selectOption({label:'无法核实'})
  await page.getByLabel('核对依据').fill('尚缺反馈')
  await page.getByText('完成核对').click()
  await page.getByText('已核对',{exact:true}).waitFor()
  console.log('PASS  same-chart filter, tags vs structure, holdout protection and locked prediction')
  await page.reload()
  await page.locator('.app-shell').waitFor()
  const cachedLocalUrls = await page.evaluate(async () => {
    const urls = []
    for (const cacheName of await caches.keys()) {
      const cache = await caches.open(cacheName)
      urls.push(...(await cache.keys()).map((request) => request.url).filter((url) => url.includes('/__local/')))
    }
    return urls
  })
  assert(cachedLocalUrls.length === 0, `Service Worker 不应缓存本地数据库或书籍：${cachedLocalUrls.join(', ')}`)

  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true))
  await page.context().setOffline(true)
  await page.reload()
  await page.locator('.app-shell').waitFor()
  await page.context().setOffline(false)
  console.log('PASS  offline reload and simulated due lesson')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${base}#/case/Z001`)
  await page.locator('.mobile-note-toggle').click()
  await page.waitForTimeout(200)
  assert(await page.locator('.case-note-dock.open').count() === 1, '手机端应能打开边看边记抽屉。')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  const overflowingElements = overflow ? await page.evaluate(() => [...document.querySelectorAll('*')].map((element) => {
    const rect = element.getBoundingClientRect()
    return { tag: element.tagName, className: element.className?.toString?.() || '', left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) }
  }).filter((item) => item.right > window.innerWidth + 1 || item.left < -1).slice(0, 12)) : []
  assert(overflow === 0, `移动端横向溢出 ${overflow}px：${JSON.stringify(overflowingElements)}`)
  assert(errors.length === 0, `浏览器错误：${errors.join(' | ')}`)

  console.log('PASS  database auto-load')
  console.log('PASS  normal chart hints, masked training, and due-review boundary')
  console.log('PASS  foundation quiz persistence, dense chart, floating notes, and search restoration')
  console.log('PASS  legacy 4/5 progress migration')
  console.log('PASS  direct mistake-only retry')
  console.log('PASS  backup export, legacy import, and malformed-record rejection')
  console.log('PASS  light, dark, and eye-care themes')
  console.log('PASS  all primary, learning, practice, and rule routes')
  console.log('PASS  service worker keeps local data out of Cache Storage')
  console.log('PASS  390px mobile layout and browser console')
} finally {
  if (browser) await browser.close()
  preview.kill()
}
