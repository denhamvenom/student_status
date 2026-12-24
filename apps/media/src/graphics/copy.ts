// The words in the starter graphics: their names, the names of their layers, and what is printed on them.

export const starterTitles = {
  result: "W / L result",
  matchDay: "Match day",
  countdown: "Event countdown",
  sponsor: "Sponsor thank-you",
};

/** An empty layer's name says what to type there. */
export const layerNames = {
  lightBackdrop: "Light backdrop",
  darkStrip: "Dark strip",
  darkStripTop: "Dark strip at the top",
  photo: "Background photo",
  goldSlash: "Gold slash",
  bigLetter: "Big letter (W or L)",
  cutout: "Cut-out photo",
  opponent: "Opponent",
  score: "Score",
  eventName: "Event name",
  logo: "Team logo",
  grain: "Film grain",
  outlineWord: "Outline word",
  bigWord: "Big word",
  goldStrip: "Gold strip",
  startTime: "Start time",
  date: "Date",
  label: "Label",
  daysToGo: "Days to go",
  dateAndTime: "Date and time",
  sponsorName: "Sponsor name",
  goldBar: "Gold bar",
  thankYouLine: "Thank-you line",
};

export const starterWords = {
  w: "W",
  match: "MATCH",
  day: "DAY",
  daysUntil: "DAYS UNTIL",
  thanks: "THANKS",
  thankYouTo: "THANK YOU TO",
  forSupporting: (teamNumber: string) => `for supporting Team ${teamNumber}`,
};
