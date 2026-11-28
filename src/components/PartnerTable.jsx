import React, { useState, useMemo, useEffect } from 'react';
import {
  ShieldAlert, ArrowUpDown, ChevronLeft, ChevronRight, Search, CheckCircle,
  Clock, XCircle, Building2, UserCheck, Phone, MapPin, MessageSquare, Star, Briefcase, Eye, X, User, Wallet, Trash2
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import axiosInstance from '../api/axiosInstance';
import BankDetailsModal from './BankDetailsModal';
import PartnerVerificationModal from './PartnerVerificationModal';
import EditPartnerPhoneModal from './EditPartnerPhoneModal';

const PartnerTable = ({ partners, onPartnerDeleted }) => {
  const { density } = useTheme();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortField, setSortField] = useState(null);
  const [sortDirection, setSortDirection] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  const [selectedPartner, setSelectedPartner] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedVerifyPartner, setSelectedVerifyPartner] = useState(null);
  const [isVerifyModalOpen, setIsVerifyModalOpen] = useState(false);
  const [selectedPhonePartner, setSelectedPhonePartner] = useState(null);
  const [isPhoneModalOpen, setIsPhoneModalOpen] = useState(false);
  const [detailPartner, setDetailPartner] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [, forceUpdate] = useState(0);

  const handleDeletePartner = async (partner) => {
    if (!partner?.id) return;
    const confirmed = window.confirm(`Delete partner "${partner.name || partner.id}" from the partner directory?`);
    if (!confirmed) return;
    setDeletingId(partner.id);
    try {
      await axiosInstance.delete(`/api/v1/data/partners/${encodeURIComponent(partner.id)}`);
      if (detailPartner?.id === partner.id) setDetailPartner(null);
      onPartnerDeleted?.(partner.id);
    } catch (err) {
      window.alert(err.response?.data?.error || err.message || 'Failed to delete partner');
    } finally {
      setDeletingId(null);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, partners.length]);

  const getStatusBadge = (status) => {
    switch ((status || '').toLowerCase()) {
      case 'active':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border-emerald-100 dark:border-emerald-900/40"><CheckCircle className="h-3 w-3" />Active</span>;
      case 'pending':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 border-amber-100 dark:border-amber-900/40"><Clock className="h-3 w-3" />Pending</span>;
      default:
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-100 dark:border-slate-700"><XCircle className="h-3 w-3" />{status || 'Unknown'}</span>;
    }
  };

  const getKycBadge = (kycStatus) => {
    switch ((kycStatus || '').toLowerCase()) {
      case 'approved':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-400 border-violet-100 dark:border-violet-900/40"><CheckCircle className="h-3 w-3" />Approved</span>;
      case 'pending':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 border-amber-100 dark:border-amber-900/40"><Clock className="h-3 w-3" />Pending</span>;
      default:
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border-rose-100 dark:border-rose-900/40"><XCircle className="h-3 w-3" />{kycStatus || 'N/A'}</span>;
    }
  };

  const filteredPartners = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return partners;
    return partners.filter((p) =>
      (p.name || '').toLowerCase().includes(query) ||
      (p.id || '').toLowerCase().includes(query) ||
      (p.phoneNumber || p.phone || '').toLowerCase().includes(query) ||
      (p.city || '').toLowerCase().includes(query) ||
      (p.selectedServiceArea || '').toLowerCase().includes(query) ||
      (p.selectedServiceType || p.category || '').toLowerCase().includes(query) ||
      (p.email || '').toLowerCase().includes(query)
    );
  }, [partners, searchQuery]);

  const sortedPartners = useMemo(() => {
    if (!sortField || !sortDirection) return filteredPartners;
    return [...filteredPartners].sort((a, b) => {
      let valA = a[sortField];
      let valB = b[sortField];
      if (sortField === 'completedCount') {
        valA = Number(valA) || 0;
        valB = Number(valB) || 0;
      } else {
        valA = (valA || '').toString().toLowerCase();
        valB = (valB || '').toString().toLowerCase();
      }
      if (sortDirection === 'asc') return valA < valB ? -1 : valA > valB ? 1 : 0;
      return valA > valB ? -1 : valA < valB ? 1 : 0;
    });
  }, [filteredPartners, sortField, sortDirection]);

  const paginatedPartners = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage;
    return sortedPartners.slice(start, start + rowsPerPage);
  }, [sortedPartners, currentPage, rowsPerPage]);

  const totalPages = Math.max(1, Math.ceil(sortedPartners.length / rowsPerPage));

  const handleSort = (field) => {
    if (sortField !== field) { setSortField(field); setSortDirection('asc'); }
    else if (sortDirection === 'asc') setSortDirection('desc');
    else { setSortField(null); setSortDirection(null); }
  };

  const renderSortIndicator = (field) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 text-slate-300 dark:text-slate-600" />;
    return sortDirection === 'asc' ? <span className="text-violet-600">▲</span> : <span className="text-violet-600">▼</span>;
  };

  const isCompact = density === 'compact';
  const thPadding = isCompact ? 'px-4 py-2.5 text-[10px]' : 'px-5 py-3.5 text-xs';
  const tdPadding = isCompact ? 'px-4 py-2.5' : 'px-5 py-3.5';
  const bodyTextSize = isCompact ? 'text-xs' : 'text-sm';
  const avatarSize = isCompact ? 'h-7 w-7 text-xs rounded-lg' : 'h-9 w-9 text-sm rounded-xl';

  return (
    <div className="space-y-4">
      {/* Search */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex items-center gap-3">
        <Search className="h-4.5 w-4.5 text-slate-400 dark:text-slate-500 shrink-0" />
        <input
          type="text"
          placeholder="Search partners by name, phone, email, service area, category, or ID..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full bg-transparent text-sm text-slate-700 dark:text-slate-200 outline-none placeholder-slate-400 dark:placeholder-slate-600"
        />
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/75 dark:bg-slate-850/50 border-b border-slate-100 dark:border-slate-800 font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider select-none">
                <th className={thPadding} onClick={() => handleSort('name')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Partner & Contact {renderSortIndicator('name')}</div>
                </th>
                <th className={thPadding}>Service Areas & City</th>
                <th className={thPadding}>Category & Verticals</th>
                <th className={thPadding} onClick={() => handleSort('completedCount')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Jobs & Rating {renderSortIndicator('completedCount')}</div>
                </th>
                <th className={thPadding} onClick={() => handleSort('status')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Status & KYC {renderSortIndicator('status')}</div>
                </th>
                <th className={`${thPadding} text-right`}>Actions</th>
              </tr>
            </thead>
            <tbody className={`divide-y divide-slate-100 dark:divide-slate-800 ${bodyTextSize}`}>
              {paginatedPartners.length > 0 ? (
                paginatedPartners.map((partner) => {
                  const phoneStr = partner.phoneNumber || partner.personalInfo?.phone || partner.phone || '';
                  const cleanDigits = phoneStr.replace(/\D/g, '');
                  const serviceType = partner.selectedServiceType || partner.personalInfo?.selectedServiceType || partner.category || 'General Cleaning';
                  const isScrapManager = serviceType.toLowerCase().includes('scrap');

                  return (
                    <tr
                      key={partner.id}
                      onClick={() => setDetailPartner(partner)}
                      className="hover:bg-slate-50/50 dark:hover:bg-slate-850/30 transition-colors cursor-pointer"
                    >
                      {/* Partner Name, Email, Phone & WhatsApp */}
                      <td className={tdPadding}>
                        <div className="flex items-start gap-3">
                          <div className={`flex items-center justify-center shrink-0 bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 font-bold text-violet-700 dark:text-violet-400 ${avatarSize}`}>
                            {(partner.name || '?').split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-bold text-slate-900 dark:text-white leading-tight capitalize">{partner.name || '—'}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[210px]">
                              {partner.email && partner.email !== '—' ? partner.email : `ID: ${partner.id?.slice(0, 14)}...`}
                            </div>
                            <div className="flex items-center gap-2 flex-wrap pt-0.5">
                              {phoneStr ? (
                                <>
                                  <a
                                    href={`tel:${phoneStr}`}
                                    className="inline-flex items-center gap-1 text-[11px] font-bold text-violet-600 dark:text-violet-400 hover:underline"
                                  >
                                    <Phone className="h-3 w-3" />
                                    {phoneStr}
                                  </a>
                                  {cleanDigits.length >= 10 && (
                                    <a
                                      href={`https://wa.me/91${cleanDigits.slice(-10)}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 text-[9px] font-bold"
                                    >
                                      <MessageSquare className="h-2.5 w-2.5" /> WA
                                    </a>
                                  )}
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedPhonePartner(partner);
                                    setIsPhoneModalOpen(true);
                                  }}
                                  className="text-[11px] font-bold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                                >
                                  + Add Phone
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Service Areas & City */}
                      <td className={`${tdPadding} max-w-[230px]`}>
                        <div className="flex items-start gap-1.5 text-xs">
                          <MapPin className="h-3.5 w-3.5 text-rose-500 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-bold text-slate-800 dark:text-slate-200">{partner.city || 'Bengaluru'}</div>
                            {partner.selectedServiceArea && (
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5 leading-snug">
                                {partner.selectedServiceArea}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Category & Skills */}
                      <td className={tdPadding}>
                        <div className="flex flex-col gap-1 max-w-[220px]">
                          <span className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-100 dark:border-violet-900/40 w-fit">
                            {serviceType}
                          </span>
                          {isScrapManager && (
                            <span className="text-[10px] font-semibold text-cyan-700 dark:text-cyan-400">
                              Includes Tank & Sump Cleaning
                            </span>
                          )}
                          {(partner.skills || []).length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {partner.skills.slice(0, 2).map((skill) => (
                                <span key={skill} className="inline-block rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                                  {skill}
                                </span>
                              ))}
                              {partner.skills.length > 2 && (
                                <span className="inline-block rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500">
                                  +{partner.skills.length - 2}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Jobs & Rating */}
                      <td className={tdPadding}>
                        <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200 text-xs">
                          <Briefcase className="h-3.5 w-3.5 text-slate-400" />
                          <span>{partner.completedCount || 0} jobs</span>
                        </div>
                        <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 mt-0.5">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          <span>{Number(partner.rating || 4.8).toFixed(1)}</span>
                        </div>
                      </td>

                      {/* Status & KYC */}
                      <td className={tdPadding}>
                        <div className="flex flex-col gap-1 items-start">
                          {getStatusBadge(partner.status)}
                          {getKycBadge(partner.kycStatus)}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className={`${tdPadding} text-right`} onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailPartner(partner)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-violet-100 dark:hover:bg-violet-900/40 text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-400 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                            title="View Full Partner Details"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPhonePartner(partner);
                              setIsPhoneModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-violet-100 dark:hover:bg-violet-900/40 text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-400 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                            title="Edit Contact Number"
                          >
                            <Phone className="h-3.5 w-3.5" />
                            Phone
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPartner(partner);
                              setIsModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-violet-100 dark:hover:bg-violet-900/40 text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-400 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                          >
                            <Building2 className="h-3.5 w-3.5" />
                            Bank
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedVerifyPartner(partner);
                              setIsVerifyModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-violet-100 dark:hover:bg-violet-900/40 text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-400 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            Verify
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeletePartner(partner)}
                            disabled={deletingId === partner.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/50 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                            title="Delete Fake/Test Partner"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan="6" className="px-6 py-12 text-center text-slate-400 dark:text-slate-500">
                    <div className="flex flex-col items-center gap-3">
                      <ShieldAlert className="h-9 w-9 text-slate-300 dark:text-slate-700" />
                      <h4 className="text-sm font-bold text-slate-800 dark:text-slate-300">No records found</h4>
                      <p className="text-xs text-slate-500 max-w-xs mx-auto leading-normal">
                        No partners match your current search or category criteria.
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="border-t border-slate-100 dark:border-slate-800 px-6 py-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between bg-slate-50/50 dark:bg-slate-850/20 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-4">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">Rows per page:</span>
            <select
              value={rowsPerPage}
              onChange={(e) => { setRowsPerPage(Number(e.target.value)); setCurrentPage(1); }}
              className="bg-transparent font-bold text-slate-700 dark:text-slate-350 outline-none cursor-pointer border border-slate-200 dark:border-slate-800 px-2.5 py-1 rounded-lg"
            >
              {[10, 25, 50, 100].map((size) => (
                <option key={size} value={size} className="bg-white dark:bg-slate-900">{size} rows</option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto">
            <span>Page <span className="font-bold text-slate-800 dark:text-slate-200">{currentPage}</span> of <span className="font-bold text-slate-800 dark:text-slate-200">{totalPages}</span> ({sortedPartners.length} partners)</span>
            <div className="flex items-center gap-1.5">
              <button onClick={() => setCurrentPage((p) => Math.max(1, p - 1))} disabled={currentPage === 1} className="flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-40 cursor-pointer">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-40 cursor-pointer">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <BankDetailsModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        partner={selectedPartner}
        onUpdate={(id, newBankDetails) => {
          if (selectedPartner && selectedPartner.id === id) {
            selectedPartner.bankDetails = newBankDetails;
          }
        }}
      />

      <PartnerVerificationModal
        isOpen={isVerifyModalOpen}
        onClose={() => setIsVerifyModalOpen(false)}
        partner={selectedVerifyPartner}
        onUpdate={(id, newKycStatus, newStatus) => {
          const index = partners.findIndex(p => p.id === id);
          if (index !== -1) {
            partners[index].kycStatus = newKycStatus;
            partners[index].status = newStatus;
          }
          forceUpdate(x => x + 1);
        }}
      />

      <EditPartnerPhoneModal
        isOpen={isPhoneModalOpen}
        onClose={() => setIsPhoneModalOpen(false)}
        partner={selectedPhonePartner}
        onUpdate={(id, newPhone) => {
          const index = partners.findIndex(p => p.id === id);
          if (index !== -1) {
            partners[index].phoneNumber = newPhone;
            partners[index].phone = newPhone;
            if (partners[index].personalInfo) {
              partners[index].personalInfo.phone = newPhone;
            }
          }
          forceUpdate(x => x + 1);
        }}
      />

      {/* Partner Full Details Modal */}
      {detailPartner && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => setDetailPartner(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200 dark:border-slate-800 max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 font-black">
                  {(detailPartner.name || '?').split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white capitalize">{detailPartner.name || 'Partner'}</h3>
                    {getStatusBadge(detailPartner.status)}
                    {getKycBadge(detailPartner.kycStatus)}
                  </div>
                  <p className="text-xs font-mono text-slate-500 mt-0.5">ID: {detailPartner.id}</p>
                </div>
              </div>
              <button
                onClick={() => setDetailPartner(null)}
                className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              <div className="grid sm:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2">
                  <span className="font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <User className="h-3.5 w-3.5 text-violet-500" /> Contact Info
                  </span>
                  <div>
                    <span className="text-slate-400 block">Phone</span>
                    <span className="font-bold text-slate-900 dark:text-white text-sm">
                      {detailPartner.phoneNumber || detailPartner.phone || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Email</span>
                    <span className="font-semibold text-slate-700 dark:text-slate-300 break-all">
                      {detailPartner.email || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">City</span>
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      {detailPartner.city || 'Bengaluru'}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2">
                  <span className="font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Wallet className="h-3.5 w-3.5 text-emerald-500" /> Performance & Earnings
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-slate-400 block">Completed Jobs</span>
                      <span className="text-base font-black text-slate-900 dark:text-white">{detailPartner.completedCount || 0}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Rating</span>
                      <span className="text-base font-black text-amber-600">{Number(detailPartner.rating || 4.8).toFixed(1)} ★</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Weekly Earnings</span>
                      <span className="font-bold text-violet-700 dark:text-violet-400">₹{Number(detailPartner.weeklyEarnings || detailPartner.earnings || 0).toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Lifetime Earnings</span>
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">₹{Number(detailPartner.totalEarnings || detailPartner.lifetimeEarnings || 0).toLocaleString('en-IN')}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-100 dark:border-slate-800 p-4 space-y-2">
                <span className="font-bold uppercase tracking-wider text-slate-400 block">Service Category, Skills & Coverage Areas</span>
                <div className="font-bold text-violet-700 dark:text-violet-300 text-sm">
                  {detailPartner.selectedServiceType || detailPartner.category || 'General Cleaning'}
                </div>
                {detailPartner.selectedServiceArea && (
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    <strong>Areas:</strong> {detailPartner.selectedServiceArea}
                  </p>
                )}
                {(detailPartner.skills || []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {detailPartner.skills.map((sk) => (
                      <span key={sk} className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold">
                        {sk}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-100 dark:border-slate-800 p-4 space-y-1">
                <span className="font-bold uppercase tracking-wider text-slate-400 block">Bank Account</span>
                {detailPartner.bankDetails?.accountNumber ? (
                  <div className="grid sm:grid-cols-3 gap-2 pt-1">
                    <div><span className="text-slate-400 block">Bank</span><span className="font-bold text-slate-800 dark:text-slate-200">{detailPartner.bankDetails.bankName || 'Verified Bank'}</span></div>
                    <div><span className="text-slate-400 block">Account No.</span><span className="font-mono font-bold text-slate-800 dark:text-slate-200">{detailPartner.bankDetails.accountNumber}</span></div>
                    <div><span className="text-slate-400 block">IFSC</span><span className="font-mono font-bold text-slate-800 dark:text-slate-200">{detailPartner.bankDetails.ifscCode || '—'}</span></div>
                  </div>
                ) : (
                  <span className="text-amber-600 font-semibold">No bank details linked yet</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PartnerTable;
