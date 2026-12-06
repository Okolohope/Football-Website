

import icon4 from "../assets/4.svg";
import icon5 from "../assets/5.svg";
import icon6 from "../assets/6.svg";
import icon7 from "../assets/7.svg";

function Features() {
  return (
    <section id="features" className="bg-gray-100 px-5 py-14 text-gray-900 sm:px-8 sm:py-20">
      <div className="mx-auto max-w-6xl text-center">
        <p className="text-xs font-bold uppercase tracking-widest text-green-600">Built for the Entire Ecosystem</p>
        <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-gray-900 sm:text-4xl">Everything You Need in One Place</h2>
        <p className="mx-auto mt-4 max-w-2xl text-sm text-gray-600 sm:text-base">
          From building verified player records to running live competitions, Elven gives players, coaches, and scouts the tools to grow.
        </p>

        <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-4">
          {[
            [icon4, "Verified Player Profiles", "Build a digital football passport with verified appearances, goals, assists, and matchday cards."],
            [icon5, "Academy & Squad Management", "Organize age-grade squads, track attendance, build 2D lineups, and back up your coaching record."],
            [icon6, "Discover Real Talent", "Scouts and clubs filter U13–U17 players by position, age bracket, and verified match stats."],
            [icon7, "Live Tournaments & Cups", "Automate group fixtures, live standings, and shareable matchday graphics for players, teams, and sponsors."],
          ].map(([icon, title, description]) => (
            <div key={title} className="group rounded-2xl border border-gray-200 bg-white p-6 text-left shadow-xs transition duration-300 hover:-translate-y-1.5 hover:border-green-500 hover:shadow-xl">
              <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-green-50 transition duration-300 group-hover:bg-green-600">
                <img src={icon} alt={title} className="h-8 w-8 object-contain" />
              </div>
              <h3 className="mt-5 text-lg font-bold text-gray-900">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-600">{description}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export default Features;