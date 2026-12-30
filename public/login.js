const form = document.getElementById('loginForm');
const usernameInput = document.getElementById('usernameInput');
const passwordInput = document.getElementById('passwordInput');
const submitBtn = document.getElementById('loginSubmitBtn');
const errorBox = document.getElementById('loginError');

const params = new URLSearchParams(window.location.search);
const nextParam = params.get('next');
const safeNext =
  nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//') && !nextParam.startsWith('/login')
    ? nextParam
    : '/';

function showError(msg) {
  if (!msg) {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
    return;
  }
  errorBox.textContent = msg;
  errorBox.classList.remove('hidden');
}

async function checkExistingSession() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    const data = await res.json();
    if (res.ok && data.authenticated) {
      window.location.replace(safeNext);
    }
  } catch {
    // stay on login page
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');

  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!username || !password) {
    showError('請輸入使用者 ID 與密碼。');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.querySelector('span').textContent = '驗證登入中...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data.ok) {
      throw new Error(data.error || '登入失敗，請確認使用者 ID 與密碼。');
    }

    window.location.replace(safeNext);
  } catch (err) {
    showError(err.message || '無法連線至伺服器，請稍後重試。');
    passwordInput.focus();
    passwordInput.select();
  } finally {
    submitBtn.disabled = false;
    submitBtn.querySelector('span').textContent = '登入系統';
  }
});

checkExistingSession();
