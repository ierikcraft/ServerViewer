'use strict';
const $ = (id) => document.getElementById(id);

function render(s) {
  $('code').textContent = s.code;
  const on = s.devices.filter((d) => d.connected);
  $('led').classList.toggle('on', on.length > 0);
  $('status').textContent = on.length ? `Conectado: ${on.map((d) => d.name).join(', ')}` : `${s.name}, esperando conexión`;
  $('none').hidden = s.devices.length > 0;
  $('devices').replaceChildren(...s.devices.map((d) => {
    const li = document.createElement('li');
    const led = document.createElement('span');
    led.className = `led${d.connected ? ' on' : ''}`;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = d.name;
    const button = document.createElement('button');
    button.textContent = 'Quitar acceso';
    button.onclick = () => host.revoke(d.id);
    li.append(led, name, button);
    return li;
  }));
  $('autostart').checked = s.autostart;
  $('awake').checked = s.keepAwake;
  $('awake-title').textContent = s.hasLid ? 'Seguir encendido con la tapa cerrada' : 'No apagar nunca la pantalla';
  $('awake-help').textContent = s.hasLid
    ? 'Solo cuando está enchufado. Con batería se suspende como siempre.'
    : 'Evita que el PC se bloquee solo y deje de verse desde el Mac.';
  if (s.keepAwake && s.hasLid && !s.lidStaysOn) $('awake-help').textContent = 'Algo ha cambiado la acción de la tapa en Windows. Desactiva y vuelve a activar esta opción.';
  const port = s.port === s.defaultPort ? '' : `:${s.port}`;
  $('address').textContent = s.addresses.length
    ? `Dirección de este PC: ${s.addresses.map((a) => a + port).join(', ')}`
    : 'Este PC no está conectado a ninguna red.';
}

$('copy').onclick = async () => {
  await host.copy();
  $('copy').textContent = 'Código copiado';
  setTimeout(() => { $('copy').textContent = 'Copiar código'; }, 1500);
};
$('renew').onclick = () => host.renew();
$('autostart').onchange = (e) => host.autostart(e.target.checked);
$('awake').onchange = async (e) => { $('error').textContent = (await host.awake(e.target.checked)).error || ''; };
host.onState(render);
const load = () => host.state().then(render);
load();
window.addEventListener('focus', load); // la dirección puede haber cambiado
