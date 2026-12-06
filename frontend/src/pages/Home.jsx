import { useState } from "react";
import { Link } from "react-router-dom";
import herofootball from "../assets/football-hero.png";
import About from "../components/About";
import Features from "../components/Features";

function Home() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuClosing, setMenuClosing] = useState(false);

  const closeMenu = () => {
    setMenuClosing(true);
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <div
        className="relative bg-cover bg-center bg-no-repeat"
        style={{
          backgroundImage: `linear-gradient(rgba(0,0,0,0.55), rgba(0,0,0,0.72)), url(${herofootball})`,
        }}
      >
        <nav className="relative flex items-center justify-between px-6 py-5 sm:px-8">
          <Link to="/">
            <img src="/eleven-wordmark.png" alt="Elven" className="h-auto w-36 sm:w-40" />
          </Link>

          <button
            onClick={() => {
              setMenuClosing(false);
              setMenuOpen(!menuOpen);
            }}
            className="text-3xl text-white md:hidden"
            aria-label="Open menu"
          >
            ☰
          </button>

          <div className="hidden items-center gap-8 text-white md:flex">
            <Link to="/" className="transition hover:text-green-400">Home</Link>
            <a href="#about" className="transition hover:text-green-400">About</a>
            <a href="#features" className="transition hover:text-green-400">Features</a>
            <Link to="/tournaments/browse" className="transition hover:text-green-400">Tournaments</Link>
            <Link to="/account" className="rounded-lg bg-green-600 px-5 py-2 font-semibold text-white transition hover:bg-green-700 hover:scale-105">Login</Link>
          </div>

          {(menuOpen || menuClosing) && (
            <div
              onAnimationEnd={() => {
                if (menuClosing) {
                  setMenuOpen(false);
                  setMenuClosing(false);
                }
              }}
              className={`fixed right-0 top-0 z-50 flex w-64 flex-col gap-2 rounded-bl-2xl bg-white p-5 text-gray-800 shadow-xl md:hidden ${menuClosing ? "menu-slide-out" : "menu-slide-in"}`}
            >
              <div className="flex justify-end">
                <button onClick={closeMenu} className="text-3xl text-gray-700 hover:text-green-700" aria-label="Close menu">×</button>
              </div>
              <Link to="/" onClick={closeMenu} className="rounded-lg px-4 py-3 font-medium transition hover:bg-green-50 hover:text-green-700">Home</Link>
              <a href="#about" onClick={closeMenu} className="rounded-lg px-4 py-3 font-medium transition hover:bg-green-50 hover:text-green-700">About</a>
              <a href="#features" onClick={closeMenu} className="rounded-lg px-4 py-3 font-medium transition hover:bg-green-50 hover:text-green-700">Features</a>
              <Link to="/tournaments/browse" onClick={closeMenu} className="rounded-lg px-4 py-3 font-medium transition hover:bg-green-50 hover:text-green-700">Tournaments</Link>
              <Link to="/account" onClick={closeMenu} className="mt-2 rounded-lg bg-green-600 px-4 py-3 text-center font-semibold text-white transition hover:bg-green-700">Login</Link>
            </div>
          )}
        </nav>

        <section className="flex min-h-[540px] flex-col items-center justify-center px-6 py-12 text-center sm:min-h-[600px]">
          <h1 className="hero-fade-up text-3xl font-bold text-white md:text-5xl">
            Your Football Journey <span className="text-green-500">Starts Here</span>
          </h1>
          <p className="hero-fade-up-delay-1 mt-5 max-w-2xl text-base text-gray-200 md:text-lg">
            Connect players, teams, and <span className="text-green-400">opportunities in one platform</span>. Built for youth academies, coaches, and tournaments on Elven.
          </p>
          <div className="hero-fade-up-delay-2 mt-8 flex w-full max-w-md flex-col gap-3 sm:max-w-none sm:flex-row sm:justify-center sm:gap-4">
            <Link to="/account" className="rounded-lg bg-green-600 px-6 py-3 font-semibold text-white transition hover:bg-green-700 hover:scale-105">Join as Player</Link>
            <Link to="/account" className="rounded-lg border border-green-500 bg-gray-950/60 px-6 py-3 font-semibold text-green-400 transition hover:bg-green-950/70 hover:scale-105">Create a Team</Link>
            <Link to="/tournaments/browse" className="rounded-lg bg-green-600 px-6 py-3 font-semibold text-white transition hover:bg-green-700 hover:scale-105">Host / View Tournament</Link>
          </div>
          <p className="hero-fade-up-delay-3 mt-6 text-xs text-gray-300 sm:text-sm">
            Squads &amp; Lineups • Live Fixtures &amp; Standings • Player Profiles • elvens.app
          </p>
        </section>
      </div>

      <About />
      <Features />

      <section className="bg-green-600 px-4 py-12 text-center text-white sm:px-6 sm:py-16 md:py-20">
        <h2 className="text-2xl font-bold sm:text-3xl md:text-4xl">Ready to Take the Next Step?</h2>
        <p className="mx-auto mt-4 max-w-2xl text-sm sm:text-base md:text-lg">Join players and teams building their football journey on Elven.</p>
        <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:mt-8 sm:flex-row sm:gap-4">
          <Link to="/player/register" className="w-full max-w-xs rounded-lg bg-white px-5 py-3 text-sm font-semibold text-green-700 transition hover:bg-gray-100 sm:w-auto sm:text-base">Join as Player</Link>
          <Link to="/account" className="w-full max-w-xs rounded-lg border border-white px-5 py-3 text-sm font-semibold text-white transition hover:bg-green-700 sm:w-auto sm:text-base">Create a Team</Link>
        </div>
      </section>

      <footer className="bg-gray-950 px-6 py-10 text-white sm:px-8 sm:py-12">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-8 md:flex-row md:items-start">
          <div className="flex flex-col items-center text-center md:items-start md:text-left">
            <img src="/eleven-wordmark.png" alt="Elven" className="h-auto w-36" />
            <p className="mt-2 text-sm text-gray-400">Players. Teams. Opportunities.</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3">
            <Link to="/" className="text-sm text-gray-300 hover:text-white">Home</Link>
            <a href="#about" className="text-sm text-gray-300 hover:text-white">About</a>
            <a href="#features" className="text-sm text-gray-300 hover:text-white">Features</a>
            <Link to="/tournaments/browse" className="text-sm text-gray-300 hover:text-white">Tournaments</Link>
            <Link to="/account" className="text-sm text-gray-300 hover:text-white">Login</Link>
          </div>
          <div className="flex flex-col items-center gap-2 text-center text-sm text-gray-300 md:items-end md:text-right">
            <a href="mailto:hello@elvens.app" className="hover:text-green-400">hello@elvens.app</a>
            <a href="https://wa.me/2348000000000" target="_blank" rel="noreferrer" className="text-green-400 hover:text-green-300">WhatsApp</a>
            <div className="flex items-center gap-4 text-xs text-gray-400">
              <a href="https://x.com/elvensapp" target="_blank" rel="noreferrer" className="hover:text-white">X</a>
              <a href="https://instagram.com/elvensapp" target="_blank" rel="noreferrer" className="hover:text-white">Instagram</a>
              <a href="https://tiktok.com/@elvensapp" target="_blank" rel="noreferrer" className="hover:text-white">TikTok</a>
            </div>
          </div>
        </div>
        <div className="mx-auto mt-8 max-w-6xl border-t border-gray-800 pt-5 text-center text-xs text-gray-400 sm:mt-10 sm:text-sm">
          © 2026 Elven (elvens.app)
        </div>
      </footer>
    </div>
  );
}

export default Home;