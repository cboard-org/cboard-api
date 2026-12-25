'use strict';

// Compares text without regard to capitals.
const EMAIL_COLLATION = { locale: 'en', strength: 2 };

// Finds every document whose email matches, whatever the capitals.
async function findByEmailIgnoringCase(Model, email) {
  if (typeof email !== 'string') return [];

  const wanted = email.trim().toLowerCase();
  const matches = await Model.find({ email: wanted })
    .collation(EMAIL_COLLATION)
    .exec();

  // The collation also skips invisible characters and equates some lookalikes,
  // such as "ﬁ" (one character) and "fi".
  return matches.filter(match => match.email.toLowerCase() === wanted);
}

module.exports = { EMAIL_COLLATION, findByEmailIgnoringCase };
