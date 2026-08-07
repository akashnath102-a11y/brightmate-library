import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Plus, Search, X, Check, ChevronRight, Trash2, Edit2, Phone,
  CreditCard, Clock, Wallet, Calendar, User, FileText, AlertCircle,
  Image as ImageIcon, Users, Receipt, ShieldCheck, Lock, LogOut,
  UserPlus, Settings
} from "lucide-react";
import { Analytics } from "@vercel/analytics/react";
import { supabase } from "./supabaseClient";

const RELATIONS = ["S/O", "D/O", "W/O"];
const PLANS = [1, 3, 6, 12];
const SHIFTS = ["Morning", "Afternoon", "Evening", "Full Day", "Night"];

// ---------- pure helpers ----------

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + Number(months));
  return d;
}

function fmtDate(d) {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function fmtDateTime(d) {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function computeStatus(student, payments) {
  const own = payments
    .filter((p) => p.studentId === student.id)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  if (own.length === 0) {
    return { tone: "overdue", label: "No payment on record", dueDate: null, latest: null };
  }
  const latest = own[0];
  const planMonths = Number(latest.planMonths || student.planMonths || 1);
  const dueDate = addMonths(latest.date, planMonths);
  const daysLeft = Math.floor((dueDate - new Date()) / 86400000);
  if (daysLeft < 0) return { tone: "overdue", label: `Overdue since ${fmtDate(dueDate)}`, dueDate, latest };
  if (daysLeft <= 5) return { tone: "due-soon", label: `Due ${fmtDate(dueDate)}`, dueDate, latest };
  return { tone: "paid", label: `Paid till ${fmtDate(dueDate)}`, dueDate, latest };
}

function compressImage(file, maxWidth = 900, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error("Could not load image"));
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function normalizeMobile(m) {
  return (m || "").replace(/[^0-9]/g, "");
}

function normalizeName(n) {
  return (n || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function nextStudentCode(students) {
  const nums = students.map((s) => {
    const m = /STU-(\d+)/.exec(s.studentCode || "");
    return m ? parseInt(m[1], 10) : 0;
  });
  const max = nums.length ? Math.max(...nums) : 0;
  return `STU-${String(max + 1).padStart(4, "0")}`;
}

async function fetchClientIp() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await fetch("https://api.ipify.org?format=json", { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error("bad response");
    const data = await res.json();
    return data.ip || "Unavailable";
  } catch {
    return "Unavailable";
  }
}

function isDuplicateDbError(err) {
  return err && (err.code === "23505" || (err.message || "").includes("duplicate key"));
}

// ---------- row <-> app-object mapping ----------

function rowToStudent(r) {
  return {
    id: r.id, studentCode: r.student_code, name: r.name, guardianRelation: r.guardian_relation,
    guardianName: r.guardian_name, mobile: r.mobile, aadhar: r.aadhar, shiftTiming: r.shift_timing,
    planMonths: r.plan_months, monthlyFee: r.monthly_fee, joinDate: r.join_date, notes: r.notes,
  };
}
function studentToRow(s) {
  return {
    student_code: s.studentCode, name: s.name, guardian_relation: s.guardianRelation,
    guardian_name: s.guardianName, mobile: s.mobile, aadhar: s.aadhar, shift_timing: s.shiftTiming,
    plan_months: Number(s.planMonths) || 1, monthly_fee: Number(s.monthlyFee) || 0,
    join_date: s.joinDate || null, notes: s.notes || null,
  };
}
function rowToPayment(r) {
  return {
    id: r.id, studentId: r.student_id, receiptNo: r.receipt_no, date: r.date, amount: Number(r.amount),
    dues: r.dues, planMonths: r.plan_months, mode: r.mode, orderNo: r.order_no,
    shiftTiming: r.shift_timing, photo: r.photo_url, enteredBy: r.entered_by, recordedAt: r.recorded_at,
  };
}
function paymentToRow(p) {
  return {
    student_id: p.studentId, receipt_no: p.receiptNo, date: p.date, amount: Number(p.amount) || 0,
    dues: p.dues, plan_months: Number(p.planMonths) || 1, mode: p.mode, order_no: p.orderNo || null,
    shift_timing: p.shiftTiming, photo_url: p.photo || null, entered_by: p.enteredBy,
  };
}
function rowToProfile(r) {
  return {
    id: r.id, name: r.name, email: r.email, role: r.role, status: r.status,
    createdAt: r.created_at, lastLoginAt: r.last_login_at, lastLoginIp: r.last_login_ip,
  };
}

function StatusPill({ tone, label }) {
  const map = {
    paid: { bg: "#E4EEE5", fg: "#2F5A3D", border: "#B9D4BC" },
    "due-soon": { bg: "#FBF0DC", fg: "#8A5B12", border: "#EBCE96" },
    overdue: { bg: "#F7E2DF", fg: "#8B2A2A", border: "#E6B4AE" },
  };
  const c = map[tone] || map.overdue;
  return (
    <span className="bl-pill" style={{ background: c.bg, color: c.fg, borderColor: c.border }}>
      {label}
    </span>
  );
}

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const [profiles, setProfiles] = useState([]);
  const [onlineIds, setOnlineIds] = useState(new Set());

  const [view, setView] = useState("library");
  const [students, setStudents] = useState([]);
  const [payments, setPayments] = useState([]);
  const [dataLoading, setDataLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [filterTone, setFilterTone] = useState("all");

  const [showStudentModal, setShowStudentModal] = useState(false);
  const [editingStudent, setEditingStudent] = useState(null);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentStudentId, setPaymentStudentId] = useState("");
  const [editingPayment, setEditingPayment] = useState(null);
  const [detailStudentId, setDetailStudentId] = useState(null);
  const [returnToDetailId, setReturnToDetailId] = useState(null);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState(null);
  const [toast, setToast] = useState("");

  // ---- auth session ----
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  const loadOwnProfile = useCallback(async () => {
    if (!session) { setProfile(null); return; }
    setProfileLoading(true);
    try {
      const { data, error } = await supabase.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
      if (error) throw error;
      setProfile(data ? rowToProfile(data) : null);
    } finally {
      setProfileLoading(false);
    }
  }, [session]);

  useEffect(() => { loadOwnProfile(); }, [loadOwnProfile]);

  // ---- library data ----
  const loadLibraryData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [sRes, pRes] = await Promise.all([
        supabase.from("students").select("*").order("name"),
        supabase.from("payments").select("*").order("date", { ascending: false }),
      ]);
      if (sRes.error) throw sRes.error;
      if (pRes.error) throw pRes.error;
      setStudents(sRes.data.map(rowToStudent));
      setPayments(pRes.data.map(rowToPayment));
    } finally {
      setDataLoading(false);
    }
  }, []);

  const loadProfiles = useCallback(async () => {
    const { data, error } = await supabase.from("profiles").select("*").order("created_at");
    if (!error) setProfiles(data.map(rowToProfile));
  }, []);

  useEffect(() => {
    if (profile?.status === "approved") {
      loadLibraryData();
      if (profile.role === "master") loadProfiles();
    }
  }, [profile, loadLibraryData, loadProfiles]);

  // ---- realtime presence: who's currently online ----
  useEffect(() => {
    if (!profile || profile.status !== "approved") return;
    const channel = supabase.channel("brightmate-online-staff", {
      config: { presence: { key: profile.id } },
    });
    channel.on("presence", { event: "sync" }, () => {
      setOnlineIds(new Set(Object.keys(channel.presenceState())));
    });
    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await channel.track({ name: profile.name, role: profile.role, online_at: new Date().toISOString() });
      }
    });
    return () => { supabase.removeChannel(channel); };
  }, [profile]);

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast(""), 3200);
  }

  // ---- auth actions ----
  async function handleSignUp(name, email, password) {
    const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { name } } });
    if (error) throw error;
    if (!data.session) {
      // Email confirmation is still enabled in Supabase — see setup notes.
      throw new Error(
        "Account created, but sign-in wasn't automatic. If your Supabase project has email confirmation " +
        "turned on, confirm via email first, or ask whoever set this up to disable email confirmation."
      );
    }
  }

  async function handleSignIn(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    const ip = await fetchClientIp();
    await supabase.from("profiles").update({ last_login_at: new Date().toISOString(), last_login_ip: ip }).eq("id", data.user.id);
    await loadOwnProfile();
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    setProfile(null);
    setView("library");
  }

  async function handleChangePassword(currentPassword, newPassword) {
    const { error: reauthError } = await supabase.auth.signInWithPassword({
      email: session.user.email, password: currentPassword,
    });
    if (reauthError) throw new Error("Your current password is incorrect.");
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  }

  // ---- student CRUD ----
  async function saveStudent(studentForm) {
    const row = studentToRow(studentForm);
    if (studentForm.id) {
      const { data, error } = await supabase.from("students").update(row).eq("id", studentForm.id).select().single();
      if (error) throw error;
      const saved = rowToStudent(data);
      setStudents((prev) => prev.map((s) => (s.id === saved.id ? saved : s)).sort((a, b) => a.name.localeCompare(b.name)));
      return saved;
    } else {
      const { data, error } = await supabase.from("students").insert(row).select().single();
      if (error) {
        if (isDuplicateDbError(error)) throw new Error("This exact name and mobile number is already registered.");
        throw error;
      }
      const saved = rowToStudent(data);
      setStudents((prev) => [...prev, saved].sort((a, b) => a.name.localeCompare(b.name)));
      return saved;
    }
  }

  async function deleteStudent(id) {
    const { error } = await supabase.from("students").delete().eq("id", id);
    if (error) throw error;
    setStudents((prev) => prev.filter((s) => s.id !== id));
    setPayments((prev) => prev.filter((p) => p.studentId !== id));
  }

  async function uploadReceiptPhoto(dataUrl, studentId) {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const path = `${studentId}/${Date.now()}.jpg`;
    const { error } = await supabase.storage.from("receipts").upload(path, blob, { contentType: "image/jpeg", upsert: true });
    if (error) throw error;
    const { data } = supabase.storage.from("receipts").getPublicUrl(path);
    return data.publicUrl;
  }

  async function savePayment(paymentForm) {
    let photo = paymentForm.photo;
    if (photo && photo.startsWith("data:")) {
      photo = await uploadReceiptPhoto(photo, paymentForm.studentId);
    }
    const row = paymentToRow({ ...paymentForm, photo });
    if (paymentForm.id) {
      const { data, error } = await supabase.from("payments").update(row).eq("id", paymentForm.id).select().single();
      if (error) throw error;
      const saved = rowToPayment(data);
      setPayments((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
      return saved;
    } else {
      const { data, error } = await supabase.from("payments").insert(row).select().single();
      if (error) throw error;
      const saved = rowToPayment(data);
      setPayments((prev) => [saved, ...prev]);
      return saved;
    }
  }

  async function deletePayment(id) {
    const { error } = await supabase.from("payments").delete().eq("id", id);
    if (error) throw error;
    setPayments((prev) => prev.filter((p) => p.id !== id));
  }

  // ---- admin actions ----
  async function updateProfileStatus(accountId, status) {
    const { error } = await supabase.from("profiles").update({ status }).eq("id", accountId);
    if (error) throw error;
    await loadProfiles();
  }
  async function deleteProfile(accountId) {
    const { error } = await supabase.from("profiles").delete().eq("id", accountId);
    if (error) throw error;
    await loadProfiles();
  }

  // ---- modal open/close helpers (fix: never stack two overlays) ----
  function openEditStudent(student) {
    setEditingStudent(student);
    setDetailStudentId(null);
    setReturnToDetailId(student.id);
    setShowStudentModal(true);
  }
  function openAddStudent() {
    setEditingStudent(null);
    setReturnToDetailId(null);
    setShowStudentModal(true);
  }
  function closeStudentModal() {
    setShowStudentModal(false);
    if (returnToDetailId) { setDetailStudentId(returnToDetailId); setReturnToDetailId(null); }
  }
  function openRecordPayment(studentId) {
    setEditingPayment(null);
    setPaymentStudentId(studentId);
    if (detailStudentId) { setReturnToDetailId(detailStudentId); setDetailStudentId(null); }
    else setReturnToDetailId(null);
    setShowPaymentModal(true);
  }
  function openEditPayment(payment) {
    setEditingPayment(payment);
    setPaymentStudentId(payment.studentId);
    if (detailStudentId) { setReturnToDetailId(detailStudentId); setDetailStudentId(null); }
    else setReturnToDetailId(null);
    setShowPaymentModal(true);
  }
  function closePaymentModal() {
    setShowPaymentModal(false);
    setEditingPayment(null);
    if (returnToDetailId) { setDetailStudentId(returnToDetailId); setReturnToDetailId(null); }
  }

  const statusById = useMemo(() => {
    const map = {};
    students.forEach((s) => { map[s.id] = computeStatus(s, payments); });
    return map;
  }, [students, payments]);

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      const matchesSearch =
        !q ||
        s.name.toLowerCase().includes(q) ||
        (s.mobile || "").includes(q) ||
        (s.aadhar || "").includes(q) ||
        (s.guardianName || "").toLowerCase().includes(q) ||
        (s.studentCode || "").toLowerCase().includes(q);
      const tone = statusById[s.id]?.tone;
      const matchesFilter = filterTone === "all" || tone === filterTone;
      return matchesSearch && matchesFilter;
    });
  }, [students, search, filterTone, statusById]);

  const stats = useMemo(() => {
    const total = students.length;
    let paid = 0, dueSoon = 0, overdue = 0, collectedThisMonth = 0;
    const thisMonthKey = todayStr().slice(0, 7);
    students.forEach((s) => {
      const t = statusById[s.id]?.tone;
      if (t === "paid") paid++; else if (t === "due-soon") dueSoon++; else overdue++;
    });
    payments.forEach((p) => {
      if ((p.date || "").slice(0, 7) === thisMonthKey) collectedThisMonth += Number(p.amount || 0);
    });
    return { total, paid, dueSoon, overdue, collectedThisMonth };
  }, [students, payments, statusById]);

  const detailStudent = students.find((s) => s.id === detailStudentId) || null;
  const detailPayments = detailStudent
    ? payments.filter((p) => p.studentId === detailStudent.id).sort((a, b) => new Date(b.date) - new Date(a.date))
    : [];

  // ---- render states ----
  if (authLoading || (session && profileLoading && !profile)) {
    return (
      <div className="bl-root">
        <div className="bl-gate"><p className="bl-gate-copy">Opening the register…</p></div>
        <Analytics />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="bl-root">
        <AuthGate onSignIn={handleSignIn} onSignUp={handleSignUp} />
        <Analytics />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="bl-root">
        <div className="bl-gate">
          <div className="bl-gate-card">
            <div className="bl-logo"><span>BL</span></div>
            <h1 className="bl-display bl-gate-title">Setting things up…</h1>
            <p className="bl-gate-copy">Your account exists but no profile was found yet. Try refreshing in a moment.</p>
            <button className="bl-btn" style={{ width: "100%" }} onClick={handleSignOut}><LogOut size={14} /> Sign out</button>
          </div>
        </div>
        <Analytics />
      </div>
    );
  }

  if (profile.status !== "approved") {
    const messages = {
      pending: "Your account is awaiting approval from the master admin.",
      rejected: "This account request was declined. Contact your master admin.",
      disabled: "This account has been disabled. Contact your master admin.",
    };
    return (
      <div className="bl-root">
        <div className="bl-gate">
          <div className="bl-gate-card">
            <div className="bl-logo"><span>BL</span></div>
            <h1 className="bl-display bl-gate-title">Brightmate Library</h1>
            <p className="bl-gate-copy" style={{ textAlign: "center" }}>{messages[profile.status] || "Access unavailable."}</p>
            <button className="bl-btn" style={{ width: "100%" }} onClick={handleSignOut}><LogOut size={14} /> Sign out</button>
          </div>
        </div>
        <Analytics />
      </div>
    );
  }

  return (
    <div className="bl-root">
      <header className="bl-header">
        <div className="bl-header-left">
          <div className="bl-logo bl-logo-sm"><span>BL</span></div>
          <div>
            <h1 className="bl-display bl-header-title">Brightmate Library</h1>
            <p className="bl-header-tag">Enrich your life — front desk register</p>
          </div>
        </div>
        <div className="bl-header-right">
          {profile.role === "master" && (
            <button className="bl-btn" onClick={() => setView(view === "admin" ? "library" : "admin")}>
              <Settings size={14} /> {view === "admin" ? "Back to register" : "Admin panel"}
            </button>
          )}
          <span className="bl-signed-in">
            <User size={14} strokeWidth={2} />
            {profile.name}
            {profile.role === "master" && <span className="bl-role-tag">Master admin</span>}
          </span>
          <button className="bl-link" onClick={() => setShowChangePasswordModal(true)}><Lock size={13} /> Change password</button>
          <button className="bl-link" onClick={handleSignOut}><LogOut size={13} /> Sign out</button>
        </div>
      </header>

      {view === "admin" && profile.role === "master" ? (
        <AdminPanel
          accounts={profiles}
          onlineIds={onlineIds}
          currentAccountId={profile.id}
          onApprove={async (a) => { await updateProfileStatus(a.id, "approved"); showToast(`${a.name} approved`); }}
          onReject={async (a) => { await updateProfileStatus(a.id, "rejected"); showToast(`${a.name}'s request declined`); }}
          onDisable={async (a) => { await updateProfileStatus(a.id, "disabled"); showToast(`${a.name}'s access disabled`); }}
          onReenable={async (a) => { await updateProfileStatus(a.id, "approved"); showToast(`${a.name}'s access restored`); }}
          onDelete={async (a) => { await deleteProfile(a.id); showToast(`${a.name} removed`); }}
        />
      ) : (
        <>
          <div className="bl-stats">
            <StatCard icon={<Users size={16} />} label="Students" value={stats.total} />
            <StatCard icon={<ShieldCheck size={16} />} label="Paid" value={stats.paid} tone="paid" />
            <StatCard icon={<Clock size={16} />} label="Due soon" value={stats.dueSoon} tone="due-soon" />
            <StatCard icon={<AlertCircle size={16} />} label="Overdue" value={stats.overdue} tone="overdue" />
            <StatCard icon={<Wallet size={16} />} label="Collected this month" value={`₹${stats.collectedThisMonth.toLocaleString("en-IN")}`} />
          </div>

          <div className="bl-toolbar">
            <div className="bl-search">
              <Search size={16} />
              <input placeholder="Search by name, mobile, guardian, aadhar or student ID" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <select className="bl-select" value={filterTone} onChange={(e) => setFilterTone(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="paid">Paid</option>
              <option value="due-soon">Due soon</option>
              <option value="overdue">Overdue</option>
            </select>
            <div className="bl-toolbar-actions">
              <button className="bl-btn" onClick={openAddStudent}><Plus size={15} /> Add student</button>
              <button className="bl-btn bl-btn-primary" onClick={() => openRecordPayment(students[0]?.id || "")} disabled={students.length === 0}>
                <Receipt size={15} /> Record payment
              </button>
            </div>
          </div>

          {dataLoading ? (
            <div className="bl-empty">Loading the register…</div>
          ) : students.length === 0 ? (
            <div className="bl-empty">
              <p className="bl-display" style={{ fontSize: 20, marginBottom: 6 }}>The register is empty</p>
              <p>Add your first student to start tracking membership and receipts.</p>
              <button className="bl-btn bl-btn-primary" style={{ marginTop: 14 }} onClick={openAddStudent}><Plus size={15} /> Add student</button>
            </div>
          ) : filteredStudents.length === 0 ? (
            <div className="bl-empty">No students match this search or filter.</div>
          ) : (
            <div className="bl-table-wrap">
              <table className="bl-table">
                <thead>
                  <tr><th>Student</th><th>Contact</th><th>Plan</th><th>Shift</th><th>Fee</th><th>Status</th><th>Last receipt</th><th></th><th></th></tr>
                </thead>
                <tbody>
                  {filteredStudents.map((s) => {
                    const status = statusById[s.id];
                    return (
                      <tr key={s.id} className="bl-row" onClick={() => setDetailStudentId(s.id)}>
                        <td>
                          <div className="bl-cell-name">{s.name} <span className="bl-code-tag">{s.studentCode}</span></div>
                          <div className="bl-cell-sub">{s.guardianRelation} {s.guardianName}</div>
                        </td>
                        <td>
                          <div className="bl-cell-sub"><Phone size={12} /> {s.mobile || "—"}</div>
                          <div className="bl-cell-sub"><CreditCard size={12} /> {s.aadhar || "—"}</div>
                        </td>
                        <td>{s.planMonths} mo</td>
                        <td>{s.shiftTiming || "—"}</td>
                        <td>₹{Number(s.monthlyFee || 0).toLocaleString("en-IN")}</td>
                        <td><StatusPill tone={status.tone} label={status.label} /></td>
                        <td className="bl-cell-sub">{status.latest ? `#${status.latest.receiptNo} · ${fmtDate(status.latest.date)}` : "—"}</td>
                        <td>
                          <button className="bl-icon-btn" title="Record a payment" onClick={(e) => { e.stopPropagation(); openRecordPayment(s.id); }}>
                            <Receipt size={15} />
                          </button>
                        </td>
                        <td><ChevronRight size={16} color="var(--bl-muted)" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {showStudentModal && (
        <StudentModal
          initial={editingStudent}
          students={students}
          onClose={closeStudentModal}
          onSave={async (student) => {
            try {
              await saveStudent(student);
              const wasEdit = !!editingStudent;
              closeStudentModal();
              showToast(wasEdit ? "Student details updated" : "Student added to the register");
            } catch (e) {
              showToast(e.message || "Couldn't save that student.");
            }
          }}
          onViewExisting={(studentId) => { setShowStudentModal(false); setReturnToDetailId(null); setDetailStudentId(studentId); }}
        />
      )}

      {showPaymentModal && (
        <PaymentModal
          students={students}
          payments={payments}
          staffName={profile.name}
          initialStudentId={paymentStudentId}
          initial={editingPayment}
          onClose={closePaymentModal}
          onSave={async (payment) => {
            try {
              const saved = await savePayment(payment);
              const wasEdit = !!editingPayment;
              closePaymentModal();
              showToast(wasEdit ? `Receipt #${saved.receiptNo} updated` : `Receipt #${saved.receiptNo} saved`);
            } catch (e) {
              showToast(e.message || "Couldn't save that receipt.");
            }
          }}
        />
      )}

      {showChangePasswordModal && (
        <ChangePasswordModal
          onClose={() => setShowChangePasswordModal(false)}
          onChangePassword={async (current, next) => {
            await handleChangePassword(current, next);
            setShowChangePasswordModal(false);
            showToast("Password updated");
          }}
        />
      )}

      {detailStudent && !showStudentModal && !showPaymentModal && (
        <DetailDrawer
          student={detailStudent}
          payments={detailPayments}
          status={statusById[detailStudent.id]}
          onClose={() => setDetailStudentId(null)}
          onEdit={() => openEditStudent(detailStudent)}
          onDelete={async () => {
            try {
              await deleteStudent(detailStudent.id);
              setDetailStudentId(null);
              showToast("Student removed from the register");
            } catch (e) {
              showToast(e.message || "Couldn't remove that student.");
            }
          }}
          onRecordPayment={() => openRecordPayment(detailStudent.id)}
          onEditPayment={(payment) => openEditPayment(payment)}
          onDeletePayment={async (id) => {
            try { await deletePayment(id); showToast("Receipt deleted"); }
            catch (e) { showToast(e.message || "Couldn't delete that receipt."); }
          }}
          onViewPhoto={(src) => setLightboxSrc(src)}
        />
      )}

      {lightboxSrc && (
        <div className="bl-lightbox" onClick={() => setLightboxSrc(null)}>
          <img src={lightboxSrc} alt="Payment receipt" />
        </div>
      )}

      {toast && <div className="bl-toast"><Check size={14} /> {toast}</div>}
      <Analytics />
    </div>
  );
}

// ---------- Auth ----------

function AuthGate({ onSignIn, onSignUp }) {
  const [mode, setMode] = useState("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  function reset() { setName(""); setEmail(""); setPassword(""); setConfirm(""); setError(""); setInfo(""); }

  async function handleSignIn() {
    setError("");
    if (!email.trim() || !password) { setError("Enter your email and password."); return; }
    setBusy(true);
    try {
      await onSignIn(email.trim(), password);
    } catch (e) {
      setError(e.message || "Couldn't sign you in.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignUp() {
    setError(""); setInfo("");
    if (!name.trim() || !email.trim() || !password) { setError("Fill in every field to continue."); return; }
    if (password.length < 6) { setError("Password should be at least 6 characters."); return; }
    if (password !== confirm) { setError("Passwords don't match."); return; }
    setBusy(true);
    try {
      await onSignUp(name.trim(), email.trim(), password);
      reset();
      setInfo("Account created. If you're the very first person to sign up, you're now the master admin — sign in below. Otherwise, wait for approval before signing in.");
      setMode("signin");
    } catch (e) {
      setError(e.message || "Couldn't create that account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bl-gate">
      <div className="bl-gate-card">
        <div className="bl-logo"><span>BL</span></div>
        <h1 className="bl-display bl-gate-title">Brightmate Library</h1>
        <p className="bl-gate-tag">Enrich your life</p>

        {mode === "signup" ? (
          <>
            <p className="bl-gate-copy">
              Request staff access. The very first account created becomes the master admin automatically —
              everyone after that needs approval.
            </p>
            <input className="bl-input" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} style={{ marginBottom: 8 }} />
            <input className="bl-input" type="email" placeholder="Email address" value={email} onChange={(e) => setEmail(e.target.value)} style={{ marginBottom: 8 }} />
            <input className="bl-input" type="password" placeholder="Choose a password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ marginBottom: 8 }} />
            <input className="bl-input" type="password" placeholder="Confirm password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            {error && <p className="bl-error">{error}</p>}
            <button className="bl-btn bl-btn-primary" style={{ width: "100%", marginTop: 10 }} onClick={handleSignUp} disabled={busy}>
              {busy ? "Sending…" : "Create account"}
            </button>
            <button className="bl-link" style={{ marginTop: 12 }} onClick={() => { reset(); setMode("signin"); }}>
              Already have an account? Sign in
            </button>
          </>
        ) : (
          <>
            <p className="bl-gate-copy">Sign in with your staff credentials.</p>
            {info && <p className="bl-info">{info}</p>}
            <input className="bl-input" type="email" placeholder="Email address" value={email} onChange={(e) => setEmail(e.target.value)} style={{ marginBottom: 8 }}
              onKeyDown={(e) => e.key === "Enter" && handleSignIn()} />
            <input className="bl-input" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSignIn()} />
            {error && <p className="bl-error">{error}</p>}
            <button className="bl-btn bl-btn-primary" style={{ width: "100%", marginTop: 10 }} onClick={handleSignIn} disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <button className="bl-link" style={{ marginTop: 12 }} onClick={() => { reset(); setMode("signup"); }}>
              <UserPlus size={13} style={{ verticalAlign: -2, marginRight: 3 }} /> New staff member? Request access
            </button>
          </>
        )}
        <p className="bl-gate-note">Only approved staff accounts can view or edit the register.</p>
      </div>
    </div>
  );
}

// ---------- Admin ----------

function AdminPanel({ accounts, onlineIds, currentAccountId, onApprove, onReject, onDisable, onReenable, onDelete }) {
  const pending = accounts.filter((a) => a.status === "pending");
  const others = accounts.filter((a) => a.status !== "pending");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [confirmPendingDeleteId, setConfirmPendingDeleteId] = useState(null);

  return (
    <div className="bl-admin">
      <section className="bl-admin-section">
        <h2 className="bl-display bl-admin-head">Currently signed in</h2>
        {onlineIds.size === 0 ? (
          <p className="bl-cell-sub">No staff are active right now.</p>
        ) : (
          <div className="bl-online-list">
            {accounts.filter((a) => onlineIds.has(a.id)).map((a) => (
              <span key={a.id} className="bl-online-chip">
                <span className="bl-online-dot" /> {a.name}
                {a.role === "master" && <span className="bl-role-tag">Master admin</span>}
              </span>
            ))}
          </div>
        )}
      </section>

      {pending.length > 0 && (
        <section className="bl-admin-section">
          <h2 className="bl-display bl-admin-head">Pending requests</h2>
          <div className="bl-admin-table-wrap">
            {pending.map((a) => (
              <div key={a.id} className="bl-admin-row">
                <div>
                  <div className="bl-cell-name">{a.name}</div>
                  <div className="bl-cell-sub">{a.email} · requested {fmtDate(a.createdAt)}</div>
                </div>
                <div className="bl-admin-row-actions">
                  <button className="bl-btn bl-btn-primary" onClick={() => onApprove(a)}><Check size={13} /> Approve</button>
                  <button className="bl-btn bl-btn-danger" onClick={() => onReject(a)}><X size={13} /> Decline</button>
                  {confirmPendingDeleteId === a.id ? (
                    <span className="bl-confirm">
                      Delete request?
                      <button className="bl-link" onClick={() => onDelete(a)}>Yes</button>
                      <button className="bl-link" onClick={() => setConfirmPendingDeleteId(null)}>No</button>
                    </span>
                  ) : (
                    <button className="bl-icon-btn" onClick={() => setConfirmPendingDeleteId(a.id)}><Trash2 size={14} /></button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="bl-admin-section">
        <h2 className="bl-display bl-admin-head">All registered users</h2>
        {others.length === 0 ? (
          <p className="bl-cell-sub">No other accounts yet.</p>
        ) : (
          <div className="bl-admin-table-wrap">
            {others.map((a) => {
              const isOnline = onlineIds.has(a.id);
              return (
                <div key={a.id} className="bl-admin-row">
                  <div>
                    <div className="bl-cell-name">
                      {a.name}
                      {a.role === "master" && <span className="bl-role-tag">Master admin</span>}
                      {a.status === "disabled" && <span className="bl-role-tag bl-role-tag-danger">Disabled</span>}
                      {a.status === "rejected" && <span className="bl-role-tag bl-role-tag-danger">Declined</span>}
                      {isOnline && <span className="bl-role-tag bl-role-tag-online">Online now</span>}
                    </div>
                    <div className="bl-cell-sub">{a.email} · registered {fmtDate(a.createdAt)}</div>
                    <div className="bl-cell-sub">
                      {a.lastLoginAt ? <>Last login {fmtDateTime(a.lastLoginAt)} · IP {a.lastLoginIp || "unavailable"}</> : "Never signed in"}
                    </div>
                  </div>
                  <div className="bl-admin-row-actions">
                    {a.id === currentAccountId ? (
                      <span className="bl-cell-sub">This is you</span>
                    ) : (
                      <>
                        {a.status === "approved" && <button className="bl-btn" onClick={() => onDisable(a)}>Disable access</button>}
                        {(a.status === "disabled" || a.status === "rejected") && <button className="bl-btn bl-btn-primary" onClick={() => onReenable(a)}>Re-approve</button>}
                        {confirmDeleteId === a.id ? (
                          <span className="bl-confirm">
                            Remove for good?
                            <button className="bl-link" onClick={() => onDelete(a)}>Yes</button>
                            <button className="bl-link" onClick={() => setConfirmDeleteId(null)}>No</button>
                          </span>
                        ) : (
                          <button className="bl-btn bl-btn-danger" onClick={() => setConfirmDeleteId(a.id)}><Trash2 size={13} /> Delete staff</button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="bl-cell-sub" style={{ marginTop: 10 }}>
          Note: "Delete staff" removes them from this directory and blocks their access immediately.
          It doesn't delete their underlying login record — that requires a server-side action Supabase's
          free client setup can't safely do from the browser. Disabling has the same practical effect.
        </p>
      </section>
    </div>
  );
}

function StatCard({ icon, label, value, tone }) {
  const toneColor = tone === "paid" ? "#2F5A3D" : tone === "due-soon" ? "#8A5B12" : tone === "overdue" ? "#8B2A2A" : "var(--bl-ink)";
  return (
    <div className="bl-stat">
      <div className="bl-stat-icon" style={{ color: toneColor }}>{icon}</div>
      <div>
        <div className="bl-stat-value" style={{ color: toneColor }}>{value}</div>
        <div className="bl-stat-label">{label}</div>
      </div>
    </div>
  );
}

function ChangePasswordModal({ onClose, onChangePassword }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit() {
    setError("");
    if (!currentPassword || !newPassword) { setError("Fill in every field."); return; }
    if (newPassword.length < 6) { setError("New password should be at least 6 characters."); return; }
    if (newPassword !== confirm) { setError("New passwords don't match."); return; }
    setBusy(true);
    try {
      await onChangePassword(currentPassword, newPassword);
    } catch (e) {
      setError(e.message || "Couldn't update your password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bl-overlay" onClick={onClose}>
      <div className="bl-card bl-index-card" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
        <div className="bl-card-head">
          <h2 className="bl-display">Change password</h2>
          <button className="bl-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="bl-form-grid" style={{ gridTemplateColumns: "1fr" }}>
          <Field label="Current password" full>
            <input className="bl-input" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
          </Field>
          <Field label="New password" full>
            <input className="bl-input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </Field>
          <Field label="Confirm new password" full>
            <input className="bl-input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSubmit()} />
          </Field>
        </div>
        {error && <p className="bl-error">{error}</p>}
        <div className="bl-card-foot">
          <button className="bl-btn" onClick={onClose}>Cancel</button>
          <button className="bl-btn bl-btn-primary" onClick={handleSubmit} disabled={busy}>{busy ? "Saving…" : "Update password"}</button>
        </div>
      </div>
    </div>
  );
}

// ---------- Students ----------

function StudentModal({ initial, students, onClose, onSave, onViewExisting }) {
  const [form, setForm] = useState(
    initial || {
      studentCode: nextStudentCode(students), name: "", guardianRelation: "S/O",
      guardianName: "", mobile: "", aadhar: "", shiftTiming: "Morning", planMonths: 1,
      monthlyFee: "", joinDate: todayStr(), notes: "",
    }
  );
  const [error, setError] = useState("");
  const [duplicateWarning, setDuplicateWarning] = useState(null);
  const [duplicateTarget, setDuplicateTarget] = useState(null);

  function set(key, val) { setForm((f) => ({ ...f, [key]: val })); setDuplicateWarning(null); }

  function attemptSave() {
    setError("");
    if (!form.name.trim()) { setError("Enter the student's name."); return; }
    if (!form.mobile.trim()) { setError("Enter a mobile number."); return; }

    const normName = normalizeName(form.name);
    const normMobile = normalizeMobile(form.mobile);

    const exact = students.find(
      (s) => s.id !== form.id && normalizeName(s.name) === normName && normalizeMobile(s.mobile) === normMobile && normMobile
    );
    if (exact) {
      setError(`${exact.name} is already registered with this exact name and mobile number (${exact.studentCode || "no code"}). Open their existing record instead of creating a new one.`);
      setDuplicateTarget(exact);
      return;
    }

    const mobileMatch = students.find(
      (s) => s.id !== form.id && normalizeMobile(s.mobile) === normMobile && normMobile && normalizeName(s.name) !== normName
    );
    if (mobileMatch && !duplicateWarning) {
      setDuplicateWarning(`This mobile number is already registered to ${mobileMatch.name} (${mobileMatch.studentCode || "no code"}). If this is a different student sharing a family phone, you can save anyway.`);
      return;
    }

    onSave({ ...form, monthlyFee: Number(form.monthlyFee) || 0, planMonths: Number(form.planMonths) });
  }

  return (
    <div className="bl-overlay" onClick={onClose}>
      <div className="bl-card bl-index-card" onClick={(e) => e.stopPropagation()}>
        <div className="bl-card-head">
          <div>
            <h2 className="bl-display">{initial ? "Edit student" : "New student"}</h2>
            <p className="bl-cell-sub" style={{ marginTop: 4 }}>{form.studentCode}</p>
          </div>
          <button className="bl-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="bl-form-grid">
          <Field label="Full name" full>
            <input className="bl-input" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Student's full name" />
          </Field>
          <Field label="Guardian">
            <div className="bl-inline-group">
              <select className="bl-select" value={form.guardianRelation} onChange={(e) => set("guardianRelation", e.target.value)}>
                {RELATIONS.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <input className="bl-input" value={form.guardianName} onChange={(e) => set("guardianName", e.target.value)} placeholder="Guardian's name" />
            </div>
          </Field>
          <Field label="Mobile number">
            <input className="bl-input" value={form.mobile} onChange={(e) => set("mobile", e.target.value.replace(/[^0-9+ ]/g, ""))} placeholder="10-digit number" />
          </Field>
          <Field label="Aadhar number">
            <input className="bl-input" value={form.aadhar} onChange={(e) => set("aadhar", e.target.value)} placeholder="XXXX XXXX XXXX" />
          </Field>
          <Field label="Shift timing">
            <select className="bl-select" value={form.shiftTiming} onChange={(e) => set("shiftTiming", e.target.value)}>
              {SHIFTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Membership plan">
            <select className="bl-select" value={form.planMonths} onChange={(e) => set("planMonths", e.target.value)}>
              {PLANS.map((p) => <option key={p} value={p}>{p} month{p > 1 ? "s" : ""}</option>)}
            </select>
          </Field>
          <Field label="Monthly fee (₹)">
            <input className="bl-input" type="number" min="0" value={form.monthlyFee} onChange={(e) => set("monthlyFee", e.target.value)} placeholder="0" />
          </Field>
          <Field label="Join date">
            <input className="bl-input" type="date" value={form.joinDate} onChange={(e) => set("joinDate", e.target.value)} />
          </Field>
          <Field label="Notes" full>
            <textarea className="bl-input" rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Optional" />
          </Field>
        </div>
        {duplicateWarning && <p className="bl-warning">{duplicateWarning}</p>}
        {error && (
          <p className="bl-error">
            {error}{" "}
            {duplicateTarget && <button className="bl-link" onClick={() => onViewExisting(duplicateTarget.id)}>Open existing record</button>}
          </p>
        )}
        <div className="bl-card-foot">
          <button className="bl-btn" onClick={onClose}>Cancel</button>
          <button className="bl-btn bl-btn-primary" onClick={attemptSave}>{duplicateWarning ? "Save anyway" : "Save student"}</button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children, full }) {
  return (
    <label className="bl-field" style={full ? { gridColumn: "1 / -1" } : undefined}>
      <span className="bl-field-label">{label}</span>
      {children}
    </label>
  );
}

// ---------- Payments ----------

function PaymentModal({ students, payments, staffName, initialStudentId, initial, onClose, onSave }) {
  const [studentId, setStudentId] = useState(initial?.studentId || initialStudentId || students[0]?.id || "");
  const student = students.find((s) => s.id === studentId);
  const isEdit = !!initial;

  const nextReceiptNo = useMemo(() => {
    const nums = payments.map((p) => parseInt(p.receiptNo, 10)).filter((n) => !isNaN(n));
    const max = nums.length ? Math.max(...nums) : 3000;
    return String(max + 1);
  }, [payments]);

  const [receiptNo, setReceiptNo] = useState(initial?.receiptNo || nextReceiptNo);
  const [date, setDate] = useState(initial?.date || todayStr());
  const [amount, setAmount] = useState(initial?.amount ?? student?.monthlyFee ?? "");
  const [dues, setDues] = useState(initial?.dues || "No");
  const [planMonths, setPlanMonths] = useState(initial?.planMonths || student?.planMonths || 1);
  const [mode, setMode] = useState(initial?.mode || "Offline");
  const [orderNo, setOrderNo] = useState(initial?.orderNo || "");
  const [shiftTiming, setShiftTiming] = useState(initial?.shiftTiming || student?.shiftTiming || "Morning");
  const [photo, setPhoto] = useState(initial?.photo || null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef(null);

  useEffect(() => {
    if (isEdit) return;
    if (student) {
      setAmount(student.monthlyFee || "");
      setPlanMonths(student.planMonths || 1);
      setShiftTiming(student.shiftTiming || "Morning");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId]);

  async function handlePhoto(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const dataUrl = await compressImage(file);
      setPhoto(dataUrl);
    } catch {
      setError("Couldn't process that photo. Try a different image.");
    } finally {
      setUploading(false);
    }
  }

  function handleSave() {
    if (!studentId) { setError("Select a student."); return; }
    if (!receiptNo.trim()) { setError("Enter a receipt number."); return; }
    if (!amount || Number(amount) <= 0) { setError("Enter the amount received."); return; }
    onSave({
      id: initial?.id, studentId, receiptNo: receiptNo.trim(), date, amount: Number(amount), dues,
      planMonths: Number(planMonths), mode, orderNo: mode === "Online" ? orderNo.trim() : "",
      shiftTiming, photo, enteredBy: initial ? `${initial.enteredBy} (edited by ${staffName})` : staffName,
    });
  }

  return (
    <div className="bl-overlay" onClick={onClose}>
      <div className="bl-card bl-receipt-card" onClick={(e) => e.stopPropagation()}>
        <div className="bl-card-head">
          <h2 className="bl-display">{isEdit ? "Edit receipt" : "Record a payment"}</h2>
          <button className="bl-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="bl-receipt-replica">
          <div className="bl-receipt-badge">
            <div className="bl-logo bl-logo-xs"><span>BL</span></div>
            <div>
              <div className="bl-receipt-title">RECEIPT</div>
              <div className="bl-receipt-sub">Brightmate Library</div>
            </div>
          </div>
          <div className="bl-receipt-row">
            <span>Receipt No.</span>
            <input className="bl-receipt-input" style={{ maxWidth: 120 }} value={receiptNo} onChange={(e) => setReceiptNo(e.target.value)} />
            <span>Date</span>
            <input className="bl-receipt-input" type="date" style={{ maxWidth: 150 }} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="bl-receipt-row">
            <span>Received from</span>
            {isEdit ? (
              <span className="bl-receipt-input" style={{ flex: 1, borderBottomStyle: "solid" }}>{student?.name || "Unknown student"}</span>
            ) : (
              <select className="bl-receipt-input" style={{ flex: 1 }} value={studentId} onChange={(e) => setStudentId(e.target.value)}>
                {students.map((s) => <option key={s.id} value={s.id}>{s.studentCode} — {s.name}</option>)}
              </select>
            )}
          </div>
          {student && (
            <div className="bl-receipt-row bl-receipt-meta">{student.studentCode} · {student.guardianRelation} {student.guardianName} · {student.mobile}</div>
          )}
          <div className="bl-receipt-row">
            <span>A sum of ₹</span>
            <input className="bl-receipt-input" type="number" min="0" style={{ maxWidth: 110 }} value={amount} onChange={(e) => setAmount(e.target.value)} />
            <span>Dues</span>
            <select className="bl-receipt-input" style={{ maxWidth: 90 }} value={dues} onChange={(e) => setDues(e.target.value)}>
              <option>No</option><option>Yes</option>
            </select>
          </div>
          <div className="bl-receipt-row">
            <span>Membership for</span>
            <select className="bl-receipt-input" style={{ maxWidth: 130 }} value={planMonths} onChange={(e) => setPlanMonths(e.target.value)}>
              {PLANS.map((p) => <option key={p} value={p}>{p} month{p > 1 ? "s" : ""}</option>)}
            </select>
            <span>Shift</span>
            <select className="bl-receipt-input" style={{ flex: 1 }} value={shiftTiming} onChange={(e) => setShiftTiming(e.target.value)}>
              {SHIFTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="bl-receipt-row">
            <span>Paid via</span>
            <label className="bl-radio"><input type="radio" checked={mode === "Offline"} onChange={() => setMode("Offline")} /> Offline</label>
            <label className="bl-radio"><input type="radio" checked={mode === "Online"} onChange={() => setMode("Online")} /> Online</label>
            {mode === "Online" && (
              <input className="bl-receipt-input" style={{ flex: 1 }} placeholder="Order number" value={orderNo} onChange={(e) => setOrderNo(e.target.value)} />
            )}
          </div>
          <div className="bl-receipt-photo">
            <button type="button" className="bl-btn" onClick={() => fileRef.current?.click()} disabled={uploading}>
              <ImageIcon size={15} /> {uploading ? "Processing…" : photo ? "Replace receipt photo" : "Upload receipt photo"}
            </button>
            <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={handlePhoto} />
            {photo && <img src={photo} alt="Receipt preview" className="bl-receipt-thumb" />}
          </div>
          <div className="bl-receipt-foot">
            <span>Entered by</span>
            <span className="bl-receipt-signature">{staffName}</span>
          </div>
        </div>
        {error && <p className="bl-error">{error}</p>}
        <div className="bl-card-foot">
          <button className="bl-btn" onClick={onClose}>Cancel</button>
          <button className="bl-btn bl-btn-primary" onClick={handleSave}>{isEdit ? "Save changes" : "Save receipt"}</button>
        </div>
      </div>
    </div>
  );
}

// ---------- Detail drawer ----------

function DetailDrawer({ student, payments, status, onClose, onEdit, onDelete, onRecordPayment, onEditPayment, onDeletePayment, onViewPhoto }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <div className="bl-overlay" onClick={onClose}>
      <div className="bl-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="bl-card-head">
          <div>
            <h2 className="bl-display" style={{ marginBottom: 2 }}>{student.name} <span className="bl-code-tag">{student.studentCode}</span></h2>
            <p className="bl-cell-sub">{student.guardianRelation} {student.guardianName}</p>
          </div>
          <button className="bl-icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <StatusPill tone={status.tone} label={status.label} />
        <div className="bl-detail-grid">
          <DetailItem icon={<Phone size={14} />} label="Mobile" value={student.mobile} />
          <DetailItem icon={<CreditCard size={14} />} label="Aadhar" value={student.aadhar || "—"} />
          <DetailItem icon={<Clock size={14} />} label="Shift" value={student.shiftTiming} />
          <DetailItem icon={<Calendar size={14} />} label="Plan" value={`${student.planMonths} month${student.planMonths > 1 ? "s" : ""}`} />
          <DetailItem icon={<Wallet size={14} />} label="Monthly fee" value={`₹${Number(student.monthlyFee || 0).toLocaleString("en-IN")}`} />
          <DetailItem icon={<Calendar size={14} />} label="Joined" value={fmtDate(student.joinDate)} />
        </div>
        {student.notes && <p className="bl-notes">{student.notes}</p>}
        <div className="bl-drawer-actions">
          <button className="bl-btn" onClick={onEdit}><Edit2 size={14} /> Edit</button>
          <button className="bl-btn bl-btn-primary" onClick={onRecordPayment}><Receipt size={14} /> Record payment</button>
          {!confirmDelete ? (
            <button className="bl-btn bl-btn-danger" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Remove</button>
          ) : (
            <span className="bl-confirm">
              Delete for good?
              <button className="bl-link" onClick={onDelete}>Yes</button>
              <button className="bl-link" onClick={() => setConfirmDelete(false)}>No</button>
            </span>
          )}
        </div>
        <h3 className="bl-display bl-drawer-subhead">Payment history</h3>
        {payments.length === 0 ? (
          <p className="bl-cell-sub">No receipts recorded yet.</p>
        ) : (
          <div className="bl-history">
            {payments.map((p) => (
              <div className="bl-history-row" key={p.id}>
                {p.photo ? (
                  <img src={p.photo} alt={`Receipt ${p.receiptNo}`} className="bl-history-thumb" onClick={() => onViewPhoto(p.photo)} />
                ) : (
                  <div className="bl-history-thumb bl-history-thumb-empty"><FileText size={16} /></div>
                )}
                <div className="bl-history-body">
                  <div className="bl-cell-name">Receipt #{p.receiptNo} · ₹{Number(p.amount).toLocaleString("en-IN")}</div>
                  <div className="bl-cell-sub">{fmtDate(p.date)} · {p.planMonths} mo · {p.mode}{p.orderNo ? ` (${p.orderNo})` : ""} · by {p.enteredBy}</div>
                </div>
                <button className="bl-icon-btn" title="Edit receipt" onClick={() => onEditPayment(p)}><Edit2 size={14} /></button>
                <button className="bl-icon-btn" title="Delete receipt" onClick={() => onDeletePayment(p.id)}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function DetailItem({ icon, label, value }) {
  return (
    <div className="bl-detail-item">
      <span className="bl-detail-icon">{icon}</span>
      <div>
        <div className="bl-cell-sub" style={{ margin: 0 }}>{label}</div>
        <div className="bl-cell-name" style={{ fontSize: 14 }}>{value}</div>
      </div>
    </div>
  );
}
