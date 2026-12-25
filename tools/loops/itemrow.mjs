/* A row of an open setlist has one \u22ef button (data-itemmenu="<place, from 0>") that opens a menu box with Move to top
   (data-item="top"), Move to bottom ("bottom") and Remove ("rm") (js/setlists.js; Jonathan, 2026-12-25).
   These helpers are what the loops and the smoke test use where they used to tap a row's own Remove button.
   Pure Playwright, no app knowledge beyond the data keys; modelled on setrow.mjs. `i` is the row's place, from 0. */

export const itemMenuSel = i => `#view [data-itemmenu="${i}"]`;

/* The menu box for row i, opened (or already open). */
export async function openItemMenu(page, i){
  const box = page.locator('.modal.menubox');
  if(!(await box.count())) await page.locator(itemMenuSel(i)).click();
  await box.waitFor({timeout: 8000});
  return box;
}
/* Taps one item of row i's menu: 'top' | 'bottom' | 'rm'. */
export async function itemAct(page, act, i){
  const box = await openItemMenu(page, i);
  await box.locator(`[data-item="${act}"]`).click();
}
