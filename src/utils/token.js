import jwt from 'jsonwebtoken';

export function setTokenCookie(res, user, remember = false) {
  const expiresIn = remember ? '30d' : (process.env.JWT_EXPIRES_IN || '1d');
  const token = jwt.sign({ sub: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn });
  res.cookie('accessToken', token, {
    httpOnly: true, secure: process.env.COOKIE_SECURE === 'true',
    sameSite: 'lax', path: '/', maxAge: remember ? 30 * 864e5 : 864e5
  });
}
export function clearTokenCookie(res) {
  res.clearCookie('accessToken', { httpOnly: true, secure: process.env.COOKIE_SECURE === 'true', sameSite: 'lax', path: '/' });
}
