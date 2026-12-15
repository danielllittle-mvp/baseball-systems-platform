import { can, type AppConfig } from '../lib/api';

const config = (roles: AppConfig['user']['roles']): AppConfig => ({
  homeFranchiseId: null, assistantEnabled: true, release: null, user: { name: 'Test', roles },
});

test('the UI shows features only for roles the user holds', () => {
  expect(can(config(['viewer']), 'ops')).toBe(false);
  expect(can(config(['viewer', 'ops']), 'ops')).toBe(true);
  expect(can(config(['viewer']), 'scouting')).toBe(false);
  expect(can(null, 'viewer')).toBe(false);
});
