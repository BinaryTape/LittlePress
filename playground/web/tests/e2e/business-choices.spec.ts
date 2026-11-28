import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openWidgetPreset } from './openPreset';

const catalog = JSON.parse(await readFile(new URL('../../public/presets/chat-widget/catalog.json', import.meta.url), 'utf8'));
const ids = ['restaurant-booking', 'multi-select-handoff', 'quick-feedback', 'meeting-slot-handoff'];
for (const width of [390, 1440]) {
  for (const id of ids) {
    test(`${id}: real choices require explicit submit at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.route('**/api/service/models', r => r.fulfill({ json: { engine: 'offline', models: [], defaults: { widget: null, report: null } } }));
      await page.goto('/playground/flow/chat-widget?lang=en');
      const scenario = catalog.scenarios.find((s: { id: string }) => s.id === id);
      await openWidgetPreset(page, scenario.title);
      const surface = page.locator('.chat-widget-host .a2ui-surface');
      await expect(surface).toBeVisible();
      if (id === 'multi-select-handoff') {
        const billing = surface.getByRole('checkbox', { name: 'Billing alerts (always on)', exact: true });
        await expect(billing).toBeChecked();
        await expect(billing).toBeDisabled();
        const digest = surface.getByRole('checkbox', { name: 'Weekly digest', exact: true });
        await digest.focus(); await page.keyboard.press('Space');
        await expect(digest).toBeChecked();
        const security = surface.getByRole('checkbox', { name: 'Security alerts', exact: true });
        await security.check();
        await surface.getByRole('button', { name: scenario.request.data.submit_label, exact: true }).click();
        await expect(page.getByText(/must NOT have more than 3 items/).first()).toBeVisible();
        await expect(page.getByText(/returned to the host from/)).toHaveCount(0);
        await expect(digest).toBeChecked();
        await expect(billing).toBeChecked();
        await security.uncheck();
      } else {
        const radios = surface.getByRole('radio');
        await expect(radios).toHaveCount(id === 'meeting-slot-handoff' ? 4 : 3);
        await expect(surface.getByRole('radio', { checked: true })).toHaveCount(0);
        await surface.getByRole('button', { name: scenario.request.data.submit_label, exact: true }).click();
        await expect(page.getByText(/returned to the host from/)).toHaveCount(0);
        await radios.first().focus(); await page.keyboard.press('Space');
        await expect(radios.first()).toBeChecked();
      }
      await expect(page.getByText(/returned to the host from/)).toHaveCount(0);
      await surface.getByRole('button', { name: scenario.request.data.submit_label, exact: true }).click();
      // The demo reports delivery to the Host, never a real booking or policy change.
      await expect(page.getByText(/returned to the host from/)).toBeVisible();
      expect(await page.locator('body').evaluate(el => el.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
