import React from 'react';
import { Filter } from 'lucide-react';

const PartnerFilter = ({ selectedCategory, onChange }) => {
  const categories = [
    { value: 'All', label: 'All Service Categories' },
    { value: 'Home Cleaning Service', label: 'Home Cleaning' },
    { value: 'Vehicle Cleaning Service', label: 'Vehicle Cleaning' },
    { value: 'Scrap and Recycling Manager', label: 'Scrap, Tank & Sump Manager' },
    { value: 'Tank Cleaning', label: 'Overhead Tank Cleaning' },
    { value: 'Sump Cleaning', label: 'Sump Cleaning' },
  ];

  return (
    <div className="flex items-center gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-2.5 rounded-xl shadow-sm md:w-72">
      <Filter className="h-4 w-4 text-slate-400 shrink-0" />
      <div className="flex-1">
        <label htmlFor="categoryFilter" className="sr-only">Filter by Service Category</label>
        <select
          id="categoryFilter"
          value={selectedCategory}
          onChange={(e) => onChange(e.target.value)}
          className="w-full bg-transparent text-xs font-bold text-slate-700 dark:text-slate-200 outline-none cursor-pointer"
        >
          {categories.map((cat) => (
            <option key={cat.value} value={cat.value} className="bg-white dark:bg-slate-900 font-semibold text-slate-700 dark:text-slate-200">
              {cat.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};

export default PartnerFilter;
