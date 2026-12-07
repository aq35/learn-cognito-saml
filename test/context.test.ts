import { buildRequestContext } from '../lambda/documents-api/context';

test('UTC を JST に変換して時刻・曜日を出す', () => {
  // 2026-12-07 (月) 00:30 UTC = 09:30 JST
  expect(buildRequestContext(new Date('2026-12-07T00:30:00Z'))).toEqual({ hour: 9, is_weekday: true });
  // 2026-12-05 (土) 15:00 UTC = 12/6 (日) 00:00 JST
  expect(buildRequestContext(new Date('2026-12-05T15:00:00Z'))).toEqual({ hour: 0, is_weekday: false });
});
