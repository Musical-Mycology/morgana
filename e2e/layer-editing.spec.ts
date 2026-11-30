// e2e/layer-editing.spec.ts
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";

let id = "";
test.beforeEach(({}, info) => { id = `e2e-layer-editing-${info.parallelIndex}`; });
test.afterEach(async ({ request }) => { await request.delete(`/api/decks/${id}`); });

const timeline = [
  { kind: "media", id: "logo", pos: { x: 0.3, y: 0.4 }, label: "Logo", width: 0.2, in: "fade", durationMs: 500 }, // 0
  { kind: "wait", ms: 1000 },                                                                                    // 1
  { kind: "text", value: "Hello festival", in: "fade", pos: { x: 0.5, y: 0.7 } },                               // 2
  { kind: "wait", ms: 1000 },                                                                                    // 3
  { kind: "media_move", id: "logo", to: { x: 0.7, y: 0.4 }, durationMs: 800 },                                  // 4
  { kind: "wait", ms: 500 },                                                                                     // 5
  { kind: "camera", to: { zoom: 2, x: 0.5, y: 0.5 }, durationMs: 1000 },                                         // 6
  { kind: "wait", ms: 1500 },                                                                                    // 7
];

async function open(page: Page, request: APIRequestContext) {
  await request.delete(`/api/decks/${id}`).catch(() => {});
  await request.post("/api/decks", { data: { id, title: "Layer editing" } });
  await request.put(`/api/decks/${id}`, { data: { version: 1, meta: { id, title: "Layer editing" }, scenes: [{ id: "s", beats: [{ id: "a", timeline }] }] } });
  await page.goto(`/editor?deck=${id}`);
  await expect(page.getByTestId("cue-row")).toHaveCount(timeline.length);
}
async function saved(request: APIRequestContext, i: number): Promise<Record<string, any>> {
  return (await (await request.get(`/api/decks/${id}`)).json()).scenes[0].beats[0].timeline[i];
}
/** Drag the centre of `loc` by a fraction of the canvas size. */
async function dragBy(page: Page, loc: ReturnType<Page["getByTestId"]>, fx: number, fy: number) {
  const host = (await page.locator(".ed__canvas-host").boundingBox())!;
  const b = (await loc.boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + fx * host.width, y + fy * host.height, { steps: 8 });
  await page.mouse.up();
}
const clockSec = (s: string) => { const m = s.match(/(\d+):(\d+(?:\.\d+)?)/)!; return Number(m[1]) * 60 + Number(m[2]); };

test("filter finds a text line; clicking selects it and boxes it on the canvas", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-filter").fill("festival");
  await expect(page.getByTestId("cue-row")).toHaveCount(1);
  await page.getByTestId("cue-row").click();
  await expect(page.getByTestId("inspector")).toContainText("Text action");
  await expect(page.locator('[data-testid="stage-box"][data-kind="text"][data-index="2"]')).toBeVisible();
});

test("inline text edit persists", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(2).dblclick();
  await page.getByTestId("cue-edit-text").fill("Hello world");
  await page.getByTestId("cue-edit-text").press("Enter");
  await expect(page.getByTestId("cue-row").nth(2)).toContainText("Hello world");
  await expect.poll(async () => (await saved(request, 2)).value).toBe("Hello world");
  await page.reload();
  await expect(page.getByTestId("cue-row").nth(2)).toContainText("Hello world");
});

test("inline wait edit shifts later start times", async ({ page, request }) => {
  await open(page, request);
  const time = page.getByTestId("cue-row").nth(2).locator(".ed__cue-time");
  const before = clockSec(await time.innerText());
  await page.getByTestId("cue-row").nth(1).dblclick();
  await page.getByTestId("cue-edit-ms").fill("2000");
  await page.getByTestId("cue-edit-ms").press("Enter");
  await expect.poll(async () => clockSec(await time.innerText()) - before).toBeCloseTo(1, 1);
});

test("drag a tile, one undo restores it; resize changes width", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(0).click();
  const box = page.locator('[data-testid="stage-box"][data-index="0"]');
  await expect(box).toBeVisible();
  await dragBy(page, box, 0.1, 0);
  await expect.poll(async () => (await saved(request, 0)).pos.x).toBeCloseTo(0.4, 1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); // body has no visible box to click
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await saved(request, 0)).pos.x).toBeCloseTo(0.3, 2);

  await page.getByTestId("cue-row").nth(0).click(); // undo clears the selection; reselect to get the resize handle
  await dragBy(page, page.getByTestId("stage-box-resize"), 0.05, 0);
  await expect.poll(async () => (await saved(request, 0)).width).toBeCloseTo(0.3, 1);
});

test("media_move shows start ghost; dragging the end changes `to`", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(4).click();
  await expect(page.getByTestId("stage-move-ghost")).toBeVisible();
  await dragBy(page, page.getByTestId("stage-move-end"), -0.1, 0);
  await expect.poll(async () => (await saved(request, 4)).to.x).toBeCloseTo(0.6, 1);
});

test("camera shows start and target frames; dragging the target pans `to`", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(6).click();
  await expect(page.getByTestId("stage-cam-from")).toBeVisible();
  await dragBy(page, page.getByTestId("stage-cam-to"), 0.1, 0);
  await expect.poll(async () => (await saved(request, 6)).to.x).toBeCloseTo(0.6, 1);
  expect((await saved(request, 6)).to.zoom).toBe(2);
});
