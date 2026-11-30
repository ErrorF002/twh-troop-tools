"use strict";

const { addDays, daysBetween, weekdayName, parseTimeOfDay, fmtTimeOfDay } = require("./format");

/**
 * Builds the "Tentative Schedule" from the event dates.
 *
 * A normal weekend (first day / middle day / last day) follows the troop's
 * usual Friday-Saturday-Sunday pattern. Longer events repeat the middle-day
 * pattern for every day between; a single-day event gets a short day-trip
 * schedule. The last day only gets the interfaith service when it is a Sunday.
 *
 * Returns [{ day: "Friday", items: [{ time, text, bullets? }] }].
 */

/** "6:00 PM" -> "6:00 pm"; anything unparseable is passed through unchanged. */
function lowerTime(str) {
  const mins = parseTimeOfDay(str);
  return mins === null ? String(str || "TBD") : fmtTimeOfDay(mins, { lower: true });
}

function buildSchedule({
  startISO, endISO,
  musterTime, departTime, eta, returnTime,
  quietTime, musterShort, chatApp,
  activityItems = [], burnBan = "unknown",
}) {
  const place = musterShort || "the meeting location";
  const chat = chatApp || "the troop group chat";
  const quiet = { time: lowerTime(quietTime), text: "Scouts in tents and quiet (remember it's a park)" };
  const ret = returnTime && returnTime !== "TBD" ? `~${lowerTime(returnTime)}` : "TBD";

  const load = { time: lowerTime(musterTime), text: `Meet at ${place} / Load gear` };
  const depart = { time: lowerTime(departTime), text: "Depart for campsite" };
  const arrive = { time: lowerTime(eta), text: "Arrive and set up camp" };
  const home = { time: ret, text: `Arrival at ${place} (Check ${chat} for updated ETA)` };

  const bullets = activityItems.length ? activityItems : null;
  const activityBlock = (time, name) => bullets
    ? { time, text: `${name}:`, bullets }
    : { time, text: `${name} - TBD` };

  const burn = burnBan === "yes" ? " (BURN BAN IN EFFECT!!)"
    : burnBan === "no" ? " (NO BURN BAN IN EFFECT!!)"
    : "";

  const firstDay = () => [load, depart, arrive, quiet];

  const middleDay = () => [
    { time: "6:30 am", text: "Wake up & personal hygiene" },
    { time: "7:00 am", text: "Start breakfast" },
    activityBlock("10:00 am", "Morning activities"),
    { time: "12:00 - 1:00 pm", text: "Lunch" },
    activityBlock("1:30 - 4:30 pm", "Afternoon activities"),
    { time: "4:30 - 7:00 pm", text: "Dinner and clean up" },
    { time: "7:00 - 9:00 pm", text: `Evening activities${burn}` },
    quiet,
  ];

  const lastDay = (isSunday) => [
    { time: "6:30 am", text: "Wake up & personal hygiene" },
    { time: "7:00 am", text: "Start breakfast" },
    { time: "9:00 am", text: "Break camp" },
    ...(isSunday ? [{ time: "10:00 am", text: "Interfaith worship service / police line" }] : []),
    { time: "10:30 am", text: "Hike out / depart" },
    home,
  ];

  const span = daysBetween(startISO, endISO);

  if (span <= 0) {
    return [{
      day: weekdayName(startISO),
      items: [
        load,
        { time: lowerTime(departTime), text: "Depart" },
        { time: lowerTime(eta), text: "Arrive" },
        activityBlock("Daytime", "Activities"),
        home,
      ],
    }];
  }

  const days = [];
  for (let i = 0; i <= span; i += 1) {
    const iso = addDays(startISO, i);
    const day = weekdayName(iso);
    if (i === 0) days.push({ day, items: firstDay() });
    else if (i === span) days.push({ day, items: lastDay(day === "Sunday") });
    else days.push({ day, items: middleDay() });
  }
  return days;
}

module.exports = { buildSchedule, lowerTime };
