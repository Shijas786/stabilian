if (new URLSearchParams(location.search).has('fund')) {
  const funding = document.querySelector('#funding');
  funding.showModal();
  funding.onclose = () => history.replaceState(null, '', '/');
  import('./funding.js').catch(() => {
    document.querySelector('#notice').textContent = 'Unable to load funding. Refresh to try again.';
  });
}
