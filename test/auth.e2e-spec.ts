import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { createTestApp, TestApp } from './utils/test-app';
import { resetState } from './utils/reset';
import { User } from 'src/users/schemas/user.schema';
import { ERole } from 'src/casl/enums/role.enum';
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
    const post = (path: string, email: string, password = PASSWORD) =>
      request(t.server).post(`/api/v1${path}`).send({ email, password });
    const shape = (res: request.Response) => ({
      status: res.status,
      statusCode: res.body.statusCode,
      message: res.body.message,
      error: res.body.error,
    });
    const noRefreshCookie = (res: request.Response) =>
      expect([].concat(res.headers['set-cookie'] ?? []).join(';')).not.toMatch(/refresh_token=/);

    it.each(['admin', 'hrA'] as const)('issues tokens to %s', async key => {
      const res = await post('/auth/admin/login', world.users[key].email).expect(201);
      expect(res.body.data.access_token).toEqual(expect.any(String));
      expect([].concat(res.headers['set-cookie'] ?? []).join(';')).toMatch(/refresh_token=/);
    });

    it('answers every failure on both portals exactly like a wrong password', async () => {
      await t.model(User.name).create({
        name: 'googleOnly',
        email: 'google-only@e2e.local',
        password: null,
        role: ERole.NORMAL_USER,
        isActive: true,
        isDeleted: false,
      });
      const wrongPassword = shape(
        await post('/auth/login', world.users.c1.email, 'wrong-password'),
      );
      expect(wrongPassword).toMatchObject({
        status: 401,
        message: 'Email hoặc mật khẩu không chính xác',
      });

      const failures = [
        await post('/auth/admin/login', world.users.c2.email), // candidate on the admin portal
        await post('/auth/login', world.users.admin.email), // admin on the candidate portal
        await post('/auth/login', world.users.hrA.email), // HR on the candidate portal
        await post('/auth/admin/login', world.users.admin.email, 'wrong-password'),
        await post('/auth/login', 'nobody@e2e.local'),
        await post('/auth/login', 'google-only@e2e.local'),
      ];
      for (const res of failures) {
        expect(shape(res)).toEqual(wrongPassword);
        noRefreshCookie(res);
      }
    });
  });
});
