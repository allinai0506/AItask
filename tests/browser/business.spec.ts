import { type Page, type Route } from '@playwright/test';
import { shiftDate } from '../../server/db/seedBootstrap';
import { test, expect, login, fixtureTask } from './fixture';

const inbox = (page: Page) => page.getByRole('button', { name: /^会议与消息待办/ }).first();
const openTaskLedger = async (page: Page) => {
  await page.getByRole('button', { name: /^(项目与任务|任务管理|任务追踪)/ }).first().click();
  await page.getByRole('button', { name: /^任务台账/ }).first().click();
};

test('meeting file stays pending until human confirmation, then appears on the dashboard', async ({ page, testApp }) => {
  const title = '浏览器验收会议';
  const minutes = `${fixtureTask}，沈总负责，两日内完成。未明确验收标准。`;
  await login(page, testApp.baseURL, 'usr-shen');
  const expand = page.getByRole('button', { name: /展开全部专业菜单/ });
  await expect(inbox(page).or(expand).first()).toBeVisible();
  if (!(await inbox(page).isVisible())) await expand.click();
  await inbox(page).click();
  await expect(page.getByRole('heading', { name: '会议与消息待办中心' })).toBeVisible();
  await page.getByRole('button', { name: '上传会议纪要', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '上传会议纪要' });
  await dialog.locator('input[type=file]').setInputFiles({
    name: `${title}.txt`, mimeType: 'text/plain', buffer: Buffer.from(minutes),
  });
  await expect(dialog.getByLabel('会议主题')).toHaveValue(title);
  await expect(dialog.getByLabel('纪要正文')).toHaveValue(minutes);
  await dialog.getByRole('button', { name: '提交拆解' }).click();
  const signalRow = page.getByRole('button').filter({ hasText: title });
  await expect(signalRow).toContainText('待人工确认');
  await signalRow.click();
  await expect(page.getByLabel('任务标题 *', { exact: true })).toHaveValue(fixtureTask);
  await expect(page.getByLabel('验收标准', { exact: true })).toHaveValue('');
  const signal = testApp.db.getSignals().find((s) => s.title === title);
  expect(signal).toBeDefined();
  expect(testApp.db.getWorkItems().filter((w) => w.sourceSignalId === signal?.id)).toHaveLength(0);

  await page.getByLabel('验收标准', { exact: true }).fill('负责人签字确认报告中三条回归结果与证据');
  await page.getByRole('button', { name: '确认转为任务' }).click();
  await expect(signalRow).toContainText('已转化为任务');
  const results = testApp.db.getWorkItems().filter((w) => w.sourceSignalId === signal?.id);
  expect(results.map((w) => ({ title: w.title, status: w.status }))).toEqual([{ title: fixtureTask, status: '待开始' }]);
  await openTaskLedger(page);
  await expect(page.getByRole('button', { name: new RegExp(fixtureTask) })).toBeVisible();
});

test('ordinary user can find own task but not an unrelated department task', async ({ browser, page, testApp }) => {
  const own = '浏览器验收隔离：本人任务';
  const foreign = '浏览器验收隔离：异部门任务';
  const sample = testApp.db.getWorkItems()[0];
  testApp.db.upsertWorkItem({
    ...sample, id: 'BROWSER-SCOPE-OWN', title: own, objective: own, ownerId: 'usr-he',
    departmentId: 'dept-prod', assigneeId: 'usr-he', assigneeType: 'human', projectId: null,
    sourceExternalId: 'BROWSER-SCOPE-OWN', status: '待开始',
  });
  testApp.db.upsertWorkItem({
    ...sample, id: 'BROWSER-SCOPE-OTHER', title: foreign, objective: foreign, ownerId: 'usr-wu',
    departmentId: 'dept-fin', assigneeId: 'usr-wu', assigneeType: 'human', projectId: null,
    sourceExternalId: 'BROWSER-SCOPE-OTHER', status: '待开始',
  });
  const director = await browser.newContext();
  try {
    const executive = await director.newPage();
    await login(executive, testApp.baseURL, 'usr-shen');
    await openTaskLedger(executive);
    await executive.getByPlaceholder('按标题、目标或项目搜索任务...').fill(foreign);
    await expect(executive.getByRole('button', { name: new RegExp(foreign) })).toBeVisible();
  } finally {
    await director.close();
  }

  await login(page, testApp.baseURL, 'usr-he');
  await openTaskLedger(page);
  const search = page.getByPlaceholder('按标题、目标或项目搜索任务...');
  await search.fill(own);
  await expect(page.getByRole('button', { name: new RegExp(own) })).toBeVisible();
  await search.fill(foreign);
  await expect(page.getByText('无匹配任务', { exact: true })).toBeVisible();
  await expect(page.getByText(foreign, { exact: true })).toHaveCount(0);
});

test('failed submission shows no success, then a double click writes exactly one task', async ({ page, testApp }) => {
  const title = '浏览器验收：提交不得重复';
  const matchingRows = () => testApp.db.getWorkItems().filter((w) => w.title === title);
  await login(page, testApp.baseURL, 'usr-shen');
  await page.getByRole('button', { name: /^新建任务(?:\s|$)/ }).click();
  const dialog = page.getByRole('dialog', { name: '新建待办任务（七要素校验）' });
  await dialog.getByLabel('任务标题 *', { exact: true }).fill(title);
  await dialog.getByLabel('1. 明确目标', { exact: true }).fill('归档测试报告');
  await dialog.locator('label').filter({ hasText: '2. 责任人' }).getByRole('combobox').selectOption('usr-shen');
  await dialog.getByLabel('3. 开始日期', { exact: true }).fill(shiftDate(0));
  await dialog.getByLabel('4. 截止日期', { exact: true }).fill(shiftDate(2));
  await dialog.locator('label').filter({ hasText: '5. 优先级' }).getByRole('combobox').selectOption('P1');
  await dialog.getByLabel('6. 交付与验收标准', { exact: true }).fill('两份报告核对完成并签字');
  await dialog.locator('label').filter({ hasText: '7. 关联项目' }).getByRole('combobox').selectOption('PRJ-101');

  let reject = true;
  let firstAcceptedRequest: () => void = () => {};
  let releaseRequests: () => void = () => {};
  const accepted = new Promise<void>((resolve) => { firstAcceptedRequest = resolve; });
  const released = new Promise<void>((resolve) => { releaseRequests = resolve; });
  let attemptCount = 0;
  const submitted: Promise<void>[] = [];
  const handle = async (route: Route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (reject) return route.fulfill({ status: 503, json: { error: '测试注入：提交暂不可用' } });
    attemptCount++;
    firstAcceptedRequest();
    const forward = released.then(() => route.continue());
    submitted.push(forward);
    await forward;
  };
  await page.route('**/api/workitems', handle);

  const submit = dialog.getByRole('button', { name: '校验七要素并创建' });
  await submit.click();
  await expect(page.getByText('测试注入：提交暂不可用', { exact: true })).toBeVisible();
  await expect(page.getByText(/已创建正式工作事项/)).toHaveCount(0);
  await expect(dialog.getByLabel('任务标题 *', { exact: true })).toHaveValue(title);
  expect(matchingRows()).toHaveLength(0);

  reject = false;
  const point = await submit.boundingBox();
  expect(point).not.toBeNull();
  try {
    const { x, y, width, height } = point!;
    await page.mouse.dblclick(x + width / 2, y + height / 2, { delay: 80 });
    await accepted;
  } finally {
    releaseRequests();
  }
  await Promise.all(submitted);
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(title) })).toHaveCount(1);
  expect(attemptCount).toBe(1);
  expect(matchingRows()).toHaveLength(1);
});
