import React from 'react';
import { Layers, Recycle, Sparkles, Home, Car, Droplets, Waves } from 'lucide-react';

const BookingFilter = ({
  selectedCategory,
  onChange,
  serviceCounts = {},
  showSubVerticals = true,
}) => {
  const primaryCategories = [
    { id: 'All', label: 'All', icon: Layers, count: serviceCounts.All },
    { id: 'Scrap & Recycling', label: 'Scrap & Recycling', icon: Recycle, count: serviceCounts['Scrap & Recycling'] },
    { id: 'Other Services', label: 'Other Services', icon: Sparkles, count: serviceCounts['Other Services'] },
  ];

  const subVerticals = [
    { id: 'House Cleaning', label: 'House Cleaning', icon: Home, count: serviceCounts['House Cleaning'] },
    { id: 'Vehicle Cleaning', label: 'Vehicle Cleaning', icon: Car, count: serviceCounts['Vehicle Cleaning'] },
    { id: 'Tank Cleaning', label: 'Tank Cleaning', icon: Droplets, count: serviceCounts['Tank Cleaning'] },
    { id: 'Sump Cleaning', label: 'Sump Cleaning', icon: Waves, count: serviceCounts['Sump Cleaning'] },
  ];

  return (
    <div className="flex flex-col gap-2 items-start sm:items-end">
      {/* Primary Service Type Filter (All | Scrap & Recycling | Other Services) */}
      <div className="flex flex-wrap bg-slate-100/80 dark:bg-slate-800/70 p-1 rounded-xl border border-slate-200 dark:border-slate-700/60 gap-1">
        {primaryCategories.map((cat) => {
          const isSelected = selectedCategory === cat.id;
          const Icon = cat.icon;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onChange(cat.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                isSelected
                  ? 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-400 shadow-xs border border-slate-200 dark:border-slate-700'
                  : 'text-slate-600 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-800 border border-transparent'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${isSelected ? 'opacity-100' : 'opacity-70'}`} />
              <span>{cat.label}</span>
              {typeof cat.count === 'number' && (
                <span className={`ml-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold ${
                  isSelected
                    ? 'bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300'
                    : 'bg-slate-200/80 dark:bg-slate-700/80 text-slate-600 dark:text-slate-300'
                }`}>
                  {cat.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Secondary vertical quick filters */}
      {showSubVerticals && (
        <div className="flex flex-wrap gap-1">
          {subVerticals.map((cat) => {
            const isSelected = selectedCategory === cat.id;
            const Icon = cat.icon;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => onChange(isSelected ? 'All' : cat.id)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer border ${
                  isSelected
                    ? 'bg-violet-600 text-white border-violet-600 shadow-xs'
                    : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-violet-300 dark:hover:border-violet-700 hover:text-violet-600 dark:hover:text-violet-400'
                }`}
              >
                <Icon className="h-3 w-3" />
                {cat.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default BookingFilter;
