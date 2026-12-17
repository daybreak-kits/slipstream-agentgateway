import {
  Select,
  SelectContent,
  SelectOptions,
  SelectTrigger,
  SelectValue,
  type SelectOptionItem,
} from "@/components/ui/select";
import { FilterControl, type FilterControlWidth } from "@/components/ui/filter-control";
import type { FilterCountLookup } from "@/lib/filter-counts";

/** 有限集合筛选的一个选项（值 + 文案，不出现在 URL 之外的语义由页面定义）。 */
export interface FilterSelectOption {
  value: string;
  label: string;
}

export interface FilterSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly FilterSelectOption[];
  /** 计数查表：来自 useFilterCounts（后端分组计数），拿不到时不显示数字。 */
  counts: FilterCountLookup;
  /** 计数维度键（后端 FilterCountGroupOut.key，如 "status"/"role"）。 */
  countGroup: string;
  /** 「全部」选项值：该选项查「全部」桶，命中 0 条时仍可选（用来清掉筛选）。 */
  allValue?: string;
  /** 无障碍名称，如「按状态筛选」。 */
  label: string;
  /** 宽度档（见 FilterControl）：默认 xs（w-28），调用点不再写 w-*。 */
  width?: FilterControlWidth;
  className?: string;
}

/**
 * 有限集合下拉筛选（W13 票 103，规范 6.7 / 7.9）。
 *
 * 选项后面显示后端算出的命中条数；0 条的选项禁用（「全部」项除外），拿不到计数
 * 时不显示数字。远程搜索下拉（AsyncCombobox）与关键词输入框不属于有限集合，
 * 不用这个组件、也不显示数量。
 */
export function FilterSelect({
  value,
  onValueChange,
  options,
  counts,
  countGroup,
  allValue,
  label,
  width = "xs",
  className,
}: FilterSelectProps) {
  const items: SelectOptionItem[] = options.map((option) => ({
    value: option.value,
    label: option.label,
    count: counts.countOf(countGroup, option.value, allValue),
    alwaysEnabled: option.value === allValue,
  }));
  return (
    <FilterControl width={width} className={className}>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectOptions options={items} />
        </SelectContent>
      </Select>
    </FilterControl>
  );
}
