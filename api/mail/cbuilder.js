'use strict';

const config = require('../../config');
const { APP_LANGS, DEFAULT_LANG } = require('../constants');

const FROM = 'Cboard AI Builder <cboard@cboard.io>';

// Copy by language. Locales without their own copy get English.
const COPY = {
  en: {
    verification: {
      subject: 'Confirm your Cboard AI Builder account',
      intro:
        'Thanks for signing up to Cboard AI Builder. Confirm your email address to finish creating your account.',
      action: 'Confirm my account',
      notes: [
        'This link expires 24 hours after you signed up.',
        'Your account also works in Cboard, with the same email and password.',
        'If you did not sign up, ignore this email. No account will be created.'
      ]
    },
    confirmation: {
      subject: 'Your Cboard AI Builder account is ready',
      intro:
        'Your email address has been confirmed. You can now sign in to Cboard AI Builder and Cboard with the same email and password.',
      action: 'Sign in',
      notes: []
    },
    fallback: 'If the button does not work, copy this link into your browser:'
  },
  es: {
    verification: {
      subject: 'Confirma tu cuenta de Cboard AI Builder',
      intro:
        'Gracias por registrarte en Cboard AI Builder. Confirma tu correo electrónico para terminar de crear tu cuenta.',
      action: 'Confirmar mi cuenta',
      notes: [
        'Este enlace caduca 24 horas después de tu registro.',
        'Tu cuenta también funciona en Cboard, con el mismo correo y contraseña.',
        'Si no te registraste, ignora este correo. No se creará ninguna cuenta.'
      ]
    },
    confirmation: {
      subject: 'Tu cuenta de Cboard AI Builder está lista',
      intro:
        'Tu correo electrónico está confirmado. Ya puedes iniciar sesión en Cboard AI Builder y en Cboard con el mismo correo y contraseña.',
      action: 'Iniciar sesión',
      notes: []
    },
    fallback: 'Si el botón no funciona, copia este enlace en tu navegador:'
  }
};

/**
 * Origin used in emailed links. It always comes from the configuration, never from the request.
 *
 * @throws if it is missing or unsafe, so activation links are never sent to the wrong place.
 */
function getCbuilderOrigin() {
  const isProduction = config.env === 'production';
  const url = new URL(
    isProduction ? process.env.CBUILDER_APP_URL : config.CBUILDER_API_URL
  );
  if (isProduction && url.protocol !== 'https:') {
    throw new Error('CBUILDER_APP_URL must use https in production');
  }
  return url.origin;
}

function render(to, type, locale, link) {
  const language = COPY[locale.split('-')[0]] || COPY.en;
  const { subject, intro, action, notes } = language[type];

  const html = [
    '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#363636;max-width:560px">',
    '<p style="font-size:20px"><strong>Cboard</strong> AI Builder</p>',
    `<p>${intro}</p>`,
    `<p><a href="${link}" style="display:inline-block;padding:12px 24px;border-radius:4px;background:#7b1fa2;color:#ffffff;text-decoration:none">${action}</a></p>`,
    `<p>${language.fallback}<br><a href="${link}">${link}</a></p>`,
    ...notes.map(note => `<p>${note}</p>`),
    '</div>'
  ].join('\n');

  const text = [intro, `${action}: ${link}`, ...notes].join('\n\n');

  return { from: FROM, to, subject, html, text };
}

const safeLocale = locale =>
  APP_LANGS.includes(locale) ? locale : DEFAULT_LANG;

function verificationMail({ email, locale, token }) {
  const lang = safeLocale(locale);
  // The token goes in the fragment so it never reaches the CBuilder server logs or the Referer header.
  const link = `${getCbuilderOrigin()}/${lang}/activate#token=${token}`;
  return render(email, 'verification', lang, link);
}

function confirmationMail({ email, locale }) {
  const lang = safeLocale(locale);
  return render(email, 'confirmation', lang, `${getCbuilderOrigin()}/${lang}/signin`);
}

module.exports = {
  getCbuilderOrigin,
  verificationMail,
  confirmationMail
};
