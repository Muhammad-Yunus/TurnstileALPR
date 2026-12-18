import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  Input,
  Select,
  Tab,
  TabList,
} from '@fluentui/react-components';
import {
  Add16Regular,
  Delete16Regular,
  Dismiss20Regular,
  Search16Regular,
} from '@fluentui/react-icons';
import { api } from '../lib/api';
import type {
  AccessStatus,
  GateRecord,
  ParkingSessionRecord,
  RegisteredVehicleRecord,
} from '../../shared/types';

interface RegistrySessionsDrawerProps {
  open: boolean;
  gates: GateRecord[];
  onClose: () => void;
}

export function RegistrySessionsDrawer({
  open,
  gates,
  onClose,
}: RegistrySessionsDrawerProps) {
  const [activeTab, setActiveTab] = useState<'vehicles' | 'sessions'>('vehicles');
  const [vehicles, setVehicles] = useState<RegisteredVehicleRecord[]>([]);
  const [sessions, setSessions] = useState<ParkingSessionRecord[]>([]);
  const [search, setSearch] = useState('');
  const [sessionFilter, setSessionFilter] = useState<string>('ALL');

  const [newPlate, setNewPlate] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newType, setNewType] = useState('Sedan');
  const [newColor, setNewColor] = useState('#2B2D30');
  const [newAccess, setNewAccess] = useState<AccessStatus>('GRANTED');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!open) return;
    try {
      const [v, s] = await Promise.all([
        api.listVehicles(search || undefined),
        api.listSessions(sessionFilter === 'ALL' ? undefined : sessionFilter),
      ]);
      setVehicles(v);
      setSessions(s);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load registry data');
    }
  }, [open, search, sessionFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const gateNameById = (id: number | null) => {
    if (!id) return '—';
    const g = gates.find((x) => x.id === id);
    return g ? `${g.code}` : `Gate #${id}`;
  };

  const handleAddVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlate.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createVehicle({
        plateNumber: newPlate,
        ownerName: newOwner || 'Registered Driver',
        vehicleType: newType || 'Sedan',
        vehicleColorHex: newColor,
        accessStatus: newAccess,
        notes: 'Registered via Registry Console',
      });
      setNewPlate('');
      setNewOwner('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register vehicle');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateAccess = async (v: RegisteredVehicleRecord, nextStatus: AccessStatus) => {
    setError(null);
    try {
      await api.updateVehicle(v.id, { accessStatus: nextStatus });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update access status');
    }
  };

  const handleDeleteVehicle = async (id: number) => {
    setError(null);
    try {
      await api.deleteVehicle(id);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove vehicle');
    }
  };

  const handleCloseSession = async (id: number) => {
    setError(null);
    try {
      await api.closeSession(id);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to close parking session');
    }
  };

  return (
    <Drawer
      type="overlay"
      position="end"
      size="large"
      open={open}
      onOpenChange={(_, data) => !data.open && onClose()}
    >
      <DrawerHeader className="!border-b !border-slate-200">
        <DrawerHeaderTitle
          action={
            <Button
              appearance="subtle"
              aria-label="Close drawer"
              icon={<Dismiss20Regular />}
              onClick={onClose}
            />
          }
        >
          Vehicle Registry &amp; Parking Sessions
        </DrawerHeaderTitle>
      </DrawerHeader>

      <DrawerBody className="space-y-4 pt-4">
        <TabList
          selectedValue={activeTab}
          onTabSelect={(_, d) => setActiveTab(d.value as 'vehicles' | 'sessions')}
        >
          <Tab value="vehicles">Registered Vehicles ({vehicles.length})</Tab>
          <Tab value="sessions">Parking Sessions ({sessions.length})</Tab>
        </TabList>

        {error && (
          <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        )}

        {activeTab === 'vehicles' ? (
          <div className="space-y-4">
            <form
              onSubmit={handleAddVehicle}
              className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2.5"
            >
              <div className="text-xs font-semibold text-slate-900">
                Register New License Plate
              </div>
              {error && <div className="text-xs text-rose-700">{error}</div>}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <Input
                  size="small"
                  placeholder="Plate (e.g. TX-9021)"
                  value={newPlate}
                  onChange={(_, d) => setNewPlate(d.value.toUpperCase())}
                  required
                />
                <Input
                  size="small"
                  placeholder="Owner / Fleet"
                  value={newOwner}
                  onChange={(_, d) => setNewOwner(d.value)}
                />
                <Input
                  size="small"
                  placeholder="Vehicle Type"
                  value={newType}
                  onChange={(_, d) => setNewType(d.value)}
                />
                <Select
                  size="small"
                  value={newAccess}
                  onChange={(_, d) => setNewAccess(d.value as AccessStatus)}
                >
                  <option value="GRANTED">GRANTED</option>
                  <option value="REGISTERED">REGISTERED</option>
                  <option value="VISITOR">VISITOR</option>
                  <option value="DENIED">DENIED</option>
                </Select>
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    value={newColor}
                    onChange={(e) => setNewColor(e.target.value)}
                    aria-label="Vehicle color"
                    className="w-8 h-7 rounded border border-slate-300 cursor-pointer"
                  />
                  <Button
                    type="submit"
                    size="small"
                    appearance="primary"
                    icon={<Add16Regular />}
                    disabled={submitting}
                    className="flex-1"
                  >
                    Add
                  </Button>
                </div>
              </div>
            </form>

            <Input
              contentBefore={<Search16Regular />}
              placeholder="Search registered plate..."
              value={search}
              onChange={(_, d) => setSearch(d.value)}
              className="w-full"
            />

            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
              {vehicles.map((v) => (
                <div
                  key={v.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="w-4 h-4 rounded border border-slate-300 shrink-0"
                      style={{ backgroundColor: v.vehicleColorHex }}
                    />
                    <div className="min-w-0">
                      <div className="font-mono-tabular font-semibold text-slate-950">
                        {v.plateNumber}
                      </div>
                      <div className="text-slate-600 truncate">
                        {v.ownerName} · {v.vehicleType}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Select
                      size="small"
                      value={v.accessStatus}
                      onChange={(_, d) => void handleUpdateAccess(v, d.value as AccessStatus)}
                    >
                      <option value="GRANTED">GRANTED</option>
                      <option value="REGISTERED">REGISTERED</option>
                      <option value="VISITOR">VISITOR</option>
                      <option value="DENIED">DENIED</option>
                    </Select>
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<Delete16Regular />}
                      aria-label={`Remove ${v.plateNumber}`}
                      onClick={() => void handleDeleteVehicle(v.id)}
                    />
                  </div>
                </div>
              ))}
              {vehicles.length === 0 && (
                <div className="p-6 text-center text-xs text-slate-500">
                  No registered vehicles matching filter.
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              {['ALL', 'IN_PARK', 'EXITED', 'INVALID_EXIT', 'DENIED'].map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setSessionFilter(status)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    sessionFilter === status
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {status.replace('_', ' ')}
                </button>
              ))}
            </div>

            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular font-semibold text-slate-950">
                        {s.plateNumber}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                          s.status === 'IN_PARK'
                            ? 'bg-emerald-100 text-emerald-800'
                            : s.status === 'EXITED'
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {s.status}
                      </span>
                    </div>
                    <div className="text-slate-600 tabular-nums">
                      Entry: {gateNameById(s.entryGateId)} (
                      {new Date(s.entryTime).toLocaleTimeString('en-GB', { hour12: false })})
                      {s.exitGateId ? ` · Exit: ${gateNameById(s.exitGateId)}` : ''}
                      {s.durationSeconds != null
                        ? ` · Duration: ${Math.round(s.durationSeconds / 60)}m`
                        : ''}
                    </div>
                  </div>
                  {s.status === 'IN_PARK' && (
                    <Button
                      size="small"
                      appearance="secondary"
                      onClick={() => void handleCloseSession(s.id)}
                    >
                      Force Exit
                    </Button>
                  )}
                </div>
              ))}
              {sessions.length === 0 && (
                <div className="p-6 text-center text-xs text-slate-500">
                  No parking sessions in this state.
                </div>
              )}
            </div>
          </div>
        )}
      </DrawerBody>
    </Drawer>
  );
}
