import { expect, test, type Locator } from '@playwright/test';

async function boundary(field: Locator, nested: boolean) {
  return field.evaluate(async (input, wrapped) => {
    const owner = wrapped ? input.parentElement! : input;
    const layers = wrapped ? [input, owner] : [input];
    // Let border and shadow transitions settle before comparing computed colors.
    await Promise.allSettled(layers.flatMap(el => el.getAnimations())
      .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
    return {
      color: getComputedStyle(owner).borderTopColor,
      layers: layers.map(el => {
        const css = getComputedStyle(el);
        return { width: css.borderWidth, shadow: css.boxShadow, outline: css.outlineStyle };
      }),
    };
  }, nested);
}

for (const [path, selector, nested] of [
  ['/login', 'input[type=tel]', false],
  ['/analysis?lab=reverse', '.lb-input-row textarea', true],
  ['/analysis', '.composer-row textarea', true],
  ['/backtest', '.date-field input[placeholder="YYYY-MM-DD"]', true],
] as const) {
  test(`${path} 鼠标和键盘聚焦只显示一层强调边框`, async ({ page }) => {
    await page.route('**/api/**', route => route.fulfill({ json: {
      user: path === '/login' ? null : {
        id: '01000000-0000-4000-8000-000000000101', nickname: '测试用户', role: 'admin',
      },
      items: [], strategies: [], jobs: [], conversations: [], threads: [], runs: [], messages: [],
      versions: [], tasks: [], history: [], batches: [], records: [], results: [], total: 0,
    } }));
    await page.goto(path);
    const field = page.locator(selector).first();
    await expect(field).toBeVisible();
    await field.blur();
    const idle = await boundary(field, nested);
    const clear = { shadow: 'none', outline: 'none' };
    const expected = [...(nested ? [{ ...clear, width: '0px' }] : []), { ...clear, width: '1px' }];
    for (const mode of ['click', 'keyboard']) {
      if (mode === 'click') {
        await field.click();
        await page.mouse.move(0, 0);
      } else {
        await page.keyboard.press('Shift+Tab');
        await expect(field).not.toBeFocused();
        await page.keyboard.press('Tab');
      }
      await expect(field).toBeFocused();
      const focused = await boundary(field, nested);
      expect.soft(focused.layers, mode).toEqual(expected);
      expect.soft(focused.color, mode).not.toBe(idle.color);
      expect.soft(focused.color, mode).not.toBe('rgba(0, 0, 0, 0)');
    }
    if (path === '/backtest') {
      await field.fill('bad');
      await page.keyboard.press('Shift+Tab');
      await expect.poll(() => field.evaluate(el => el.matches(':user-invalid'))).toBe(true);
      const invalid = await boundary(field, nested);
      await page.keyboard.press('Tab');
      await expect(field).toBeFocused();
      const again = await boundary(field, nested);
      expect(again.color).not.toBe(invalid.color);
      expect(again.layers).toEqual(expected);
    }
  });
}
