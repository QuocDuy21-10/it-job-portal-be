import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { createTestApp, TestApp } from './utils/test-app';
import { resetState } from './utils/reset';
import { createJobBody, login, PASSWORD, seedWorld, World } from './utils/fixtures';

describe('Auth (e2e)', () => {
  let t: TestApp;
  let world: World;
  let c1Token: string;

  beforeAll(async () => {
    t = await createTestApp();
    await resetState(t.app);
    world = await seedWorld(t);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('login with the right password returns an access token and a refresh cookie', async () => {
    const { accessToken, refreshCookie } = await login(t.server, world.users.c1.email);
    c1Token = accessToken;

    expect(accessToken).toEqual(expect.any(String));
    expect(refreshCookie).toMatch(/^refresh_token=.+/);
  });

  // Only HS256 is issued; the strategy used to take any HMAC algorithm signed with the same secret.
  it('rejects an access token signed with another algorithm', async () => {
    const { accessToken } = await login(t.server, world.users.c1.email);
    const jwt = new JwtService();
    const forged = jwt.sign(jwt.decode<object>(accessToken), {
      secret: process.env.JWT_ACCESS_TOKEN_SECRET,
      algorithm: 'HS512',
    });

    await request(t.server)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    await request(t.server)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401);
  });

  it('login with a wrong password is 401', async () => {
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: world.users.c1.email, password: 'wrong-password' })
      .expect(401);
  });

  it('resend-code rejects a Mongo operator as email instead of querying with it', async () => {
    // Before the fix `{ $regex }` reached findOne and the two business messages leaked whether a match existed.
    const res = await request(t.server)
      .post('/api/v1/auth/resend-code')
      .send({ email: { $regex: '^' } })
      .expect(400);
    expect(JSON.stringify(res.body.message)).not.toMatch(/kích hoạt|không tồn tại/);

    const unknown = await request(t.server)
      .post('/api/v1/auth/resend-code')
      .send({ email: 'nobody-e2e@example.com' })
      .expect(400);
    expect(unknown.body.message).toBe('Người dùng không tồn tại');
  });

  it('GET /auth/me needs a valid access token', async () => {
    await request(t.server).get('/api/v1/auth/me').expect(401);
    await request(t.server)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer not-a-jwt')
      .expect(401);

    const { accessToken } = await login(t.server, world.users.c2.email);
    const res = await request(t.server)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(res.body.data.user.email).toBe(world.users.c2.email);
  });

  it('refresh issues a new access token, and logout revokes the refresh token', async () => {
    const { accessToken, refreshCookie } = await login(t.server, world.users.hrA.email);
    // shortcut: refresh JWT has no jti, so a token minted in the same second as login is identical; drop once jti lands.
    await new Promise(resolve => setTimeout(resolve, 1100));

    const refreshed = await request(t.server)
      .get('/api/v1/auth/refresh')
      .set('Cookie', refreshCookie)
      .expect(200);
    expect(refreshed.body.data.access_token).toEqual(expect.any(String));
    // Rotation keeps the session id, so the access token from before the refresh stays valid.
    await request(t.server)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const rotated =
      ([].concat(refreshed.headers['set-cookie'] ?? []) as string[])
        .find(c => /^refresh_token=[^;]+/.test(c)) // skip the empty clearing cookie
        ?.split(';')[0] ?? refreshCookie;

    await request(t.server)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', rotated)
      .expect(201);

    await request(t.server).get('/api/v1/auth/refresh').set('Cookie', rotated).expect(401);
    for (const token of [accessToken, refreshed.body.data.access_token]) {
      await request(t.server)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
    }
  });

  it('a candidate cannot create a job (403)', async () => {
    // Reuses the token from the first test: each user logs in once per file (no jti, see Global Constraints).
    await request(t.server)
      .post('/api/v1/jobs')
      .set('Authorization', `Bearer ${c1Token}`)
      .send(createJobBody(world.companyA))
      .expect(403);
  });

  describe('admin portal login', () => {
    const adminLogin = (email: string, password = PASSWORD) =>
      request(t.server).post('/api/v1/auth/admin/login').send({ email, password });

    it.each(['admin', 'hrA'] as const)('issues tokens to %s', async key => {
      const res = await adminLogin(world.users[key].email).expect(201);
      expect(res.body.data.access_token).toEqual(expect.any(String));
      expect([].concat(res.headers['set-cookie'] ?? []).join(';')).toMatch(/refresh_token=/);
    });

    it('refuses a candidate with 403 and sets no refresh cookie', async () => {
      const res = await adminLogin(world.users.c2.email).expect(403);
      expect(res.body.message).toBe('Tài khoản này không có quyền truy cập trang quản trị.');
      expect([].concat(res.headers['set-cookie'] ?? []).join(';')).not.toMatch(/refresh_token=/);
    });

    it('a wrong password is still 401', async () => {
      await adminLogin(world.users.admin.email, 'wrong-password').expect(401);
    });

    it.each(['admin', 'hrA'] as const)('the candidate endpoint refuses %s with 403', async key => {
      const res = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: world.users[key].email, password: PASSWORD })
        .expect(403);
      expect(res.body.message).toBe('Tài khoản quản trị vui lòng đăng nhập tại trang quản trị.');
      expect([].concat(res.headers['set-cookie'] ?? []).join(';')).not.toMatch(/refresh_token=/);
    });
  });
});
