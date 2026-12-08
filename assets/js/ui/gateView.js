import { CONFIG } from '../config.js';
import { el, icon } from '../utils/dom.js';
import { friendlyMessage } from '../utils/errors.js';

/**
 * Pantalla de acceso con la estética del control (rojo/negro + vidrio):
 * a la izquierda INICIAR SESIÓN (ADMINISTRADOR/USUARIO); a la derecha el botón redondo
 * ENTRAR COMO INVITADO, que toma la primera unidad de exhibición libre (sin elegir de una lista).
 */
export class GateView {
  #host; #session; #api; #resolve = null; #msg; #guestBtn; #guestState;

  constructor({ host, session, api }) { this.#host = host; this.#session = session; this.#api = api; }

  /** Muestra «Comprobando sesión…» mientras se intenta recuperar una sesión previa. */
  checking() {
    this.#host.hidden = false;
    this.#host.replaceChildren(el('div', { cls: 'gate-box gate-checking', children: [this.#brand(), this.#pill('Comprobando sesión…', 'busy')] }));
  }

  close() { this.#host.hidden = true; this.#host.replaceChildren(); }

  /** Resuelve cuando hay una sesión válida. */
  open() {
    this.#host.hidden = false;
    this.#host.replaceChildren(el('div', { cls: 'gate-box', children: [this.#brand(), el('div', { cls: 'gate-pad', children: [this.#loginZone(), this.#guestZone()] }), this.#credits()] }));
    this.#availability();
    this.#host.querySelector('input')?.focus();
    return new Promise((r) => { this.#resolve = r; });
  }

  #brand() {
    return el('header', { cls: 'gate-brand', children: [icon('gamepad'), el('h1', { cls: 'gate-title', text: CONFIG.APP_NAME })] });
  }

  #pill(text, kind = 'idle') {
    return el('p', { cls: 'gate-pill', attrs: { role: 'status', 'data-kind': kind }, children: [el('span', { cls: 'log-label', text: 'Acceso' }), el('strong', { text })] });
  }

  #loginZone() {
    const mk = (type, attrs) => el('input', { cls: 'gate-input', attrs: { type, required: '', ...attrs } });
    const email = mk('email', { id: 'gate-email', autocomplete: 'username', maxlength: '190', placeholder: 'correo@ejemplo.com' });
    const pw = mk('password', { id: 'gate-pw', autocomplete: 'current-password', maxlength: '200', placeholder: '••••••••' });
    this.#msg = el('p', { cls: 'gate-error', attrs: { role: 'alert', hidden: '' } });
    const submit = el('button', { cls: 'gate-enter', attrs: { type: 'submit' }, children: [icon('play'), el('span', { text: 'Entrar' })] });
    const form = el('form', { cls: 'gate-zone gate-login', attrs: { novalidate: '', 'aria-labelledby': 'gate-login-title' }, children: [
      el('h2', { cls: 'gate-sub', attrs: { id: 'gate-login-title' }, text: 'Iniciar sesión' }),
      el('label', { cls: 'gate-label', attrs: { for: 'gate-email' }, text: 'Correo' }), email,
      el('label', { cls: 'gate-label', attrs: { for: 'gate-pw' }, text: 'Contraseña' }), pw,
      this.#msg, submit] });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      this.#error(''); submit.disabled = true;
      try { await this.#session.login(email.value.trim(), pw.value); pw.value = ''; this.#done(); }
      catch (err) { this.#error(err.status === 401 ? 'Correo o contraseña incorrectos.' : friendlyMessage(err)); }
      finally { submit.disabled = false; }
    });
    return form;
  }

  #guestZone() {
    this.#guestBtn = el('button', { cls: 'gate-guest-btn', attrs: { type: 'button', 'aria-describedby': 'gate-guest-hint' }, children: [icon('car'), el('span', { text: 'Entrar como invitado' })] });
    this.#guestBtn.addEventListener('click', () => this.#enterAsGuest());
    this.#guestState = el('p', { cls: 'gate-guest-state', attrs: { 'aria-live': 'polite' }, text: 'Buscando unidad disponible…' });
    return el('section', { cls: 'gate-zone gate-guest', attrs: { 'aria-labelledby': 'gate-guest-title' }, children: [
      el('h2', { cls: 'gate-sub', attrs: { id: 'gate-guest-title' }, text: 'Sin cuenta' }),
      this.#guestBtn,
      el('p', { cls: 'gate-hint', attrs: { id: 'gate-guest-hint' }, text: `Prueba de ${CONFIG.GUEST_MINUTES_HINT} minutos con una unidad de exhibición: DETENER y demos de fábrica.` }),
      this.#guestState] });
  }

  async #catalogo() { return (await this.#api.get(CONFIG.ENDPOINTS.catalogo)) ?? []; }

  /** Solo informativo: cuántas unidades de exhibición están libres. El botón siempre se puede pulsar. */
  async #availability() {
    try {
      const todas = await this.#catalogo();
      const libres = todas.filter((u) => u.disponible).length;
      if (!todas.length) { this.#guestInfo('Por ahora no hay unidades de exhibición', 'busy'); return; }
      this.#guestInfo(libres ? `${libres} unidad${libres === 1 ? '' : 'es'} disponible${libres === 1 ? '' : 's'}` : 'Todas las unidades están en uso', libres ? 'ok' : 'busy');
    } catch (e) { this.#guestInfo(friendlyMessage(e), 'error'); }
  }

  async #enterAsGuest() {
    this.#guestBtn.disabled = true; this.#guestBtn.dataset.state = 'sending';
    this.#guestInfo('Preparando tu sesión…', 'busy');
    try {
      const todas = await this.#catalogo();
      const libres = todas.filter((u) => u.disponible);
      if (!todas.length) { this.#guestInfo('Por ahora no hay unidades de exhibición.', 'busy'); return; }
      if (!libres.length) { this.#guestInfo('Todas las unidades están en uso. Intenta en un momento.', 'busy'); return; }
      let last = null;
      for (const u of libres) {                         // si otra persona la tomó un instante antes (409), prueba la siguiente
        try { await this.#session.startGuest(u.id_unidad); this.#done(); return; }
        catch (err) { last = err; if (err.status !== 409) break; }
      }
      throw last;
    } catch (err) {
      this.#guestInfo(err?.status === 409 ? 'Las unidades se acaban de ocupar. Intenta en un momento.' : friendlyMessage(err), 'error');
    } finally {
      if (this.#guestBtn.isConnected) { this.#guestBtn.disabled = false; delete this.#guestBtn.dataset.state; }
    }
  }

  #guestInfo(text, kind) { this.#guestState.textContent = text; this.#guestState.dataset.kind = kind; }

  #credits() {
    return el('footer', { cls: 'gate-footer', text: `© ${CONFIG.YEAR} ${CONFIG.APP_NAME} · Desarrollado por ${CONFIG.STUDENT_NAME}` });
  }

  #error(t) { this.#msg.textContent = t; this.#msg.hidden = !t; }
  #done() { this.close(); this.#resolve?.(); }
}
