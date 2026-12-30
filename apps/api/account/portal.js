'use strict'

{
  const phoneButton = document.getElementById('tel')
  const message = document.getElementById('telMessage')
  for (const button of document.querySelectorAll('[data-support]')) {
    button.onclick = () => document.getElementById('support').showModal()
  }
  function showPhone(open) {
    message.hidden = !open
    phoneButton.setAttribute('aria-expanded', String(open))
  }
  phoneButton.onmouseenter = () => showPhone(true)
  phoneButton.onmouseleave = () => showPhone(false)
  phoneButton.onclick = () => showPhone(true)
  phoneButton.onblur = () => showPhone(false)
  document.addEventListener('click', (event) => {
    if (!phoneButton.contains(event.target)) showPhone(false)
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') showPhone(false)
  })
}
