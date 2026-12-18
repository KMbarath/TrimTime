import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const API = import.meta.env.VITE_API_URL || "http://localhost:3001";
let accessToken = null;

async function request(path, options = {}, retry = true) {
  const { headers: requestHeaders, ...fetchOptions } = options;
  const response = await fetch(`${API}${path}`, {
    ...fetchOptions,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(requestHeaders || {})
    }
  });
  if (response.status === 401 && retry && accessToken && !path.startsWith("/api/auth/")) {
    const refreshed = await fetch(`${API}/api/auth/refresh`, { method: "POST", credentials: "include" });
    if (refreshed.ok) {
      accessToken = (await refreshed.json()).token;
      return request(path, options, false);
    }
    accessToken = null;
  }
  if (!response.ok) throw new Error((await response.json()).error || "Request failed");
  return response.status === 204 ? null : response.json();
}

function SignIn({ onSignedIn }) {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [developmentCode, setDevelopmentCode] = useState("");
  const [message, setMessage] = useState("");

  async function requestCode(event) {
    event.preventDefault();
    setMessage("");
    try {
      const result = await request("/api/auth/request-otp", {
        method: "POST",
        body: JSON.stringify({ phone })
      });
      setDevelopmentCode(result.developmentCode || "");
      setMessage("If this number can sign in, a verification code has been sent.");
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    setMessage("");
    try {
      const result = await request("/api/auth/verify-otp", {
        method: "POST",
        body: JSON.stringify({ phone, code })
      });
      accessToken = result.token;
      onSignedIn(result.user);
    } catch (error) {
      setMessage(error.message);
    }
  }

  return <section className="card">
    <h1>Sign in to TrimTime</h1>
    <form onSubmit={requestCode}>
      <Field label="Phone number" type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} required />
      <button>Send verification code</button>
    </form>
    <form onSubmit={verifyCode}>
      <Field label="Verification code" inputMode="numeric" value={code} onChange={(event) => setCode(event.target.value)} required />
      <button>Verify and sign in</button>
    </form>
    {developmentCode && <p className="message">Development code: {developmentCode}</p>}
    {message && <p className="message">{message}</p>}
  </section>;
}

function Field({ label, ...props }) {
  return <label>{label}<input {...props} /></label>;
}

function Empty({ text }) {
  return <div class="empty">{text}</div>;
}

function Customer({ salons, services, barbers, refresh }) {
  const [salonId, setSalonId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [barberId, setBarberId] = useState("");
  const [customer, setCustomer] = useState("");
  const [message, setMessage] = useState("");
  const [startAt, setStartAt] = useState("");

  async function bookAppointment(event) {
    event.preventDefault();
    setMessage("");
    try {
      await request("/api/appointments", {
        method: "POST",
        body: JSON.stringify({ customer, salonId, serviceId, barberId: barberId || null, startAt })
      });
      setMessage("Appointment request submitted.");
      refresh();
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function joinQueue(event) {
    event.preventDefault();
    setMessage("");
    try {
      await request("/api/visits", {
        method: "POST",
        body: JSON.stringify({ type: "walk-in", salonId, serviceId, barberId: barberId || null, customer })
      });
      setMessage("Added to the live queue.");
      refresh();
    } catch (error) {
      setMessage(error.message);
    }
  }

  return (
    <section>
      <div className="hero">
        <p className="eyebrow">Salon discovery & queue</p>
        <h1>Find your next cut</h1>
      </div>
      {salons.length === 0 ? <Empty text="No salons are available yet." /> :
        <div className="customer-actions">
        <form className="card" onSubmit={joinQueue}>
          <h2>Join walk-in queue</h2>
          <Field label="Customer name" value={customer} onChange={(e) => setCustomer(e.target.value)} required />
          <label>Salon<select value={salonId} onChange={(e) => setSalonId(e.target.value)} required>
            <option value="">Select salon</option>
            {salons.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Service<select value={serviceId} onChange={(e) => setServiceId(e.target.value)} required>
            <option value="">Select service</option>
            {services.filter((item) => !salonId || item.salonId === salonId).map((item) =>
              <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Barber (optional)<select value={barberId} onChange={(e) => setBarberId(e.target.value)}>
            <option value="">Any available barber</option>
            {barbers.filter((item) => !salonId || item.salonId === salonId).map((item) =>
              <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <button>Join walk-in queue</button>
          {message && <p className="message">{message}</p>}
        </form>
        <form className="card" onSubmit={bookAppointment}>
          <h2>Book appointment</h2>
          <Field label="Customer name" value={customer} onChange={(e) => setCustomer(e.target.value)} required />
          <label>Salon<select value={salonId} onChange={(e) => setSalonId(e.target.value)} required>
            <option value="">Select salon</option>
            {salons.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Service<select value={serviceId} onChange={(e) => setServiceId(e.target.value)} required>
            <option value="">Select service</option>
            {services.filter((item) => !salonId || item.salonId === salonId).map((item) =>
              <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <Field label="Date and time" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} required />
          <button>Request appointment</button>
          {message && <p className="message">{message}</p>}
        </form>
        </div>}
      <div className="grid">
        {salons.map((salon) => <article className="card salon" key={salon.id}>
          <h2>{salon.name}</h2><p>{salon.address || "Address not provided"}</p>
        </article>)}
      </div>
    </section>
  );
}

function Owner({ salons, services, barbers, refresh }) {
  const [salon, setSalon] = useState({ name: "", address: "" });
  const [service, setService] = useState({ salonId: "", name: "", duration: "", price: "" });
  const [barber, setBarber] = useState({ salonId: "", name: "" });

  async function create(path, body, reset) {
    await request(path, { method: "POST", body: JSON.stringify(body) });
    reset();
    refresh();
  }

  return <section>
    <h1>Salon management</h1>
    <div className="grid">
      <form className="card" onSubmit={(e) => { e.preventDefault(); create("/api/salons", salon, () => setSalon({ name: "", address: "" })); }}>
        <h2>Add salon</h2>
        <Field label="Name" value={salon.name} onChange={(e) => setSalon({ ...salon, name: e.target.value })} required />
        <Field label="Address" value={salon.address} onChange={(e) => setSalon({ ...salon, address: e.target.value })} />
        <button>Add salon</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); create("/api/services", service, () => setService({ salonId: "", name: "", duration: "", price: "" })); }}>
        <h2>Add service</h2>
        <label>Salon<select value={service.salonId} onChange={(e) => setService({ ...service, salonId: e.target.value })} required>
          <option value="">Select salon</option>{salons.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <Field label="Name" value={service.name} onChange={(e) => setService({ ...service, name: e.target.value })} required />
        <Field label="Duration (minutes)" type="number" value={service.duration} onChange={(e) => setService({ ...service, duration: e.target.value })} required />
        <Field label="Price" type="number" value={service.price} onChange={(e) => setService({ ...service, price: e.target.value })} required />
        <button>Add service</button>
      </form>
      <form className="card" onSubmit={(e) => { e.preventDefault(); create("/api/barbers", barber, () => setBarber({ salonId: "", name: "" })); }}>
        <h2>Add barber</h2>
        <label>Salon<select value={barber.salonId} onChange={(e) => setBarber({ ...barber, salonId: e.target.value })} required>
          <option value="">Select salon</option>{salons.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <Field label="Name" value={barber.name} onChange={(e) => setBarber({ ...barber, name: e.target.value })} required />
        <button>Add barber</button>
      </form>
    </div>
  </section>;
}

function Queue({ visits, refresh }) {
  async function update(id, status) {
    await request(`/api/visits/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
    refresh();
  }
  return <section>
    <h1>Live queue</h1>
    {visits.length === 0 ? <Empty text="The queue is empty." /> :
      <div className="list">{visits.map((visit) => <article className="card row" key={visit.id}>
        <div><strong>{visit.customer}</strong><small>{visit.status}</small></div>
        <div className="actions">
          {["waiting", "serving", "completed", "cancelled"].map((status) =>
            <button className="secondary" key={status} onClick={() => update(visit.id, status)}>{status}</button>)}
        </div>
      </article>)}</div>}
  </section>;
}

function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({ salons: [], services: [], barbers: [], visits: [], appointments: [], reviews: [], payments: [] });
  const [error, setError] = useState("");

  async function refresh() {
    try {
      const [salons, services, barbers, visits, appointments, reviews, payments] = await Promise.all([
        request("/api/salons"), request("/api/services"), request("/api/barbers"), request("/api/visits"),
        request("/api/appointments"), request("/api/reviews"), request("/api/payments")
      ]);
      setData({ salons, services, barbers, visits, appointments, reviews, payments });
      setError("");
    } catch (error) {
      setError(error.message);
    }
  }

  useEffect(() => {
    fetch(`${API}/api/auth/refresh`, { method: "POST", credentials: "include" })
      .then(async (response) => {
        if (!response.ok) return;
        const session = await response.json();
        accessToken = session.token;
        setUser(session.user);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (user) refresh();
  }, [user]);

  async function signOut() {
    try {
      await request("/api/auth/logout", { method: "POST" });
    } finally {
      accessToken = null;
      setUser(null);
      setData({ salons: [], services: [], barbers: [], visits: [], appointments: [], reviews: [], payments: [] });
    }
  }

  if (loading) return <div className="app"><main><p>Loading session…</p></main></div>;
  if (!user) return <div className="app"><main><SignIn onSignedIn={setUser} /></main></div>;

  const role = user.role === "super_admin" ? "Admin" : user.role[0].toUpperCase() + user.role.slice(1);

  return <div className="app">
    <header><strong>TrimTime</strong><nav><span>{role}</span><button onClick={signOut}>Sign out</button></nav></header>
    <main>
      {error && <div className="error">API unavailable: {error}. Start the API server.</div>}
      {role === "Customer" && <Customer {...data} refresh={refresh} />}
      {role === "Owner" && <Owner {...data} refresh={refresh} />}
      {(role === "Barber" || role === "Staff") && <Queue visits={data.visits} refresh={refresh} />}
      {role === "Admin" && <section><h1>Platform overview</h1><div className="stats">
        {Object.entries({ salons: data.salons.length, services: data.services.length, barbers: data.barbers.length, visits: data.visits.length, appointments: data.appointments.length, reviews: data.reviews.length, payments: data.payments.length }).map(([key, value]) =>
          <article className="card" key={key}><strong>{value}</strong><span>{key}</span></article>)}
      </div></section>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")).render(<App />);
