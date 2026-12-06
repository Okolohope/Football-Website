import squad from "../assets/squad.jpg";
import herofootball from "../assets/football-hero.png";
import icon1 from "../assets/1.svg";
import icon2 from "../assets/2.svg";
import icon3 from "../assets/3.svg";

function About() {
  return (
    <section id="about" className="bg-white px-5 py-16 text-gray-900 sm:px-8 sm:py-24">
      <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2">
        <div className="space-y-6">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-green-600">About Elven • The Origin Story</p>
            <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-gray-900 sm:text-4xl">
              Talent isn&apos;t missing. The structure to track it is.
            </h2>
          </div>
          <div className="space-y-4 text-sm leading-relaxed text-gray-600 sm:text-base">
            <p>
              <strong className="font-semibold text-gray-900">Elven</strong> is built to turn every local cup, school league, and academy match into a verified digital record—replacing torn exercise books and forgotten chats with transparent stats.
            </p>
            <p>
              Players can build verified profiles and showcase their abilities, while coaches and academies manage squads, run automated tournaments, and get discovered by real scouts and sponsors.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2.5 pt-2 sm:gap-4">
            {[
              [icon1, "More Visibility"],
              [icon2, "Better Opportunities"],
              [icon3, "Stronger Communities"],
            ].map(([icon, title]) => (
              <div key={title} className="rounded-2xl border border-green-200 bg-green-50 p-3 text-center transition duration-300 hover:-translate-y-1 hover:border-green-500 hover:shadow-md sm:p-5">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-white shadow-xs sm:h-14 sm:w-14">
                  <img src={icon} alt={title} className="h-8 w-8 object-contain sm:h-10 sm:w-10" />
                </div>
                <h3 className="mt-3 text-xs font-bold text-gray-900 sm:text-sm">{title}</h3>
              </div>
            ))}
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-lg pb-8 pt-4 sm:pb-10">
          <div className="overflow-hidden rounded-2xl border border-gray-100 shadow-xl">
            <img src={squad} alt="Elven football squad huddle" className="h-64 w-full object-cover transition duration-500 hover:scale-105 sm:h-80" />
          </div>
          <div className="animate-float-slow absolute -bottom-2 left-2 w-44 overflow-hidden rounded-xl border-2 border-white bg-gray-900 shadow-xl sm:left-4 sm:w-52">
            <img src={herofootball} alt="Matchday pitch telemetry" className="h-20 w-full object-cover opacity-80 sm:h-24" />
            <div className="px-3 py-2 text-left">
              <p className="text-[11px] font-bold uppercase tracking-wide text-green-400">U13–U17 Youth Football</p>
              <p className="text-xs text-gray-200">Verified Match &amp; Squad Data</p>
            </div>
          </div>
          <div className="animate-float-delayed absolute right-2 top-0 rounded-xl border border-green-100 bg-white px-3.5 py-2.5 text-left shadow-lg sm:right-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-green-600">Every Match Counts</p>
            <p className="text-xs font-semibold text-gray-800">Players • Academies • Cups</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export default About;