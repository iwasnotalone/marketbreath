import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chromium } from '@playwright/test'

// 按应用入口顺序加载 CSS，不启动服务、不调用 auth 接口。
const entry = new URL('../src/main.tsx', import.meta.url)
const imports = readFileSync(entry, 'utf8').matchAll(/^import\s+['"]([^'"]+\.css)['"]/gm)
const styles = Array.from(imports, ([, path]) => readFileSync(new URL(path, entry), 'utf8'))

function card(field) {
  return `<main class="auth-screen"><section class="auth-card" data-slot="card">
    <form class="research-form">
      <label>手机号码<input type="tel"></label>${field}
      <button class="primary">登录</button>
    </form>
  </section></main>`
}

const loginForms = card('<label>密码<input type="password"></label>') +
  card('<label>验证码<div class="otp-field"><input><button type="button">获取验证码</button></div></label>')

async function openPage(t) {
  assert.ok(styles.length, 'No CSS imports found in src/main.tsx')
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  await page.setContent(`<!doctype html><head>${styles.map(css => `<style>${css}</style>`).join('')}</head><body>${loginForms}</body>`)
  return page
}

test('login fields use the full row while OTP controls share a row', async t => {
  const page = await openPage(t)
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
    for (const [width, expected] of [[390, 308], [320, 238], [1440, 362]]) {
      await t.test(`${theme} ${width}px`, async () => {
        await page.setViewportSize({ width, height: 844 })
        const [phone, password, submit, otpPhone, code, send, otpSubmit] = await page
          .locator('.auth-card :is(input, button)').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
        assert.deepEqual([phone.width, password.width, submit.width, otpPhone.width, otpSubmit.width], Array(5).fill(expected))
        assert.equal(phone.left, password.left)
        assert.ok(phone.bottom <= password.top && password.bottom <= submit.top)
        assert.ok(otpPhone.bottom <= code.top && code.bottom <= otpSubmit.top)
        // workspace.css 把发送按钮放进输入框右内边距。
        assert.equal(code.left, otpPhone.left)
        assert.ok(send.width > 0 && send.height > 0 && send.right <= otpPhone.right)
        assert.ok(send.top >= code.top && send.top + send.height / 2 < code.bottom)
        const padding = await page.locator('.otp-field input').evaluate(node => parseFloat(getComputedStyle(node).paddingRight))
        assert.ok(code.right - padding <= send.left && code.width > padding)
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await page.locator('input[type=tel]').first().focus()
        await page.keyboard.press('Tab')
        assert.ok(await page.locator('input[type=password]').evaluate(node => node.matches(':focus-visible')))
        await page.locator('.otp-field button').click({ trial: true })
      })
    }
  }
})

test('ordinary research form keeps two mobile columns', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  await page.setContent(`<!doctype html><head>${styles.map(css => `<style>${css}</style>`).join('')}</head><body>
    <form class="research-form"><label>开始日期<input></label><label>结束日期<input></label><label>股票代码<input></label></form></body>`)
  for (const width of [320, 390]) {
    await t.test(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 844 })
      const [first, second, third] = await page.locator('form label').evaluateAll(labels =>
        labels.map(label => label.getBoundingClientRect().toJSON()))
      assert.equal(first.top, second.top)
      assert.ok(first.width > 0 && first.right <= second.left && second.right <= width)
      assert.equal(first.left, third.left)
      assert.ok(third.top >= first.bottom)
    })
  }
})
