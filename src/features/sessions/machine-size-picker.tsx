import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { MACHINE_BOX_FACES, machineBoxView } from "#/domain/machine-box";
import {
	MACHINE_SIZES,
	type MachineSizeId,
	machineFits,
	machineSize,
	machineSpecShort,
} from "#/domain/machine-size";
import { useMenuPlace } from "./menu-shift";

function MachineBox({
	of,
	size,
	close,
}: {
	of: MachineSizeId;
	size: number;
	close?: boolean;
}) {
	return (
		<svg
			className="machine-box"
			width={size}
			height={size}
			viewBox={machineBoxView(of, close)}
			fill="currentColor"
			aria-hidden="true"
		>
			{MACHINE_BOX_FACES[of].map(({ points, opacity }) => (
				<polygon key={points} points={points} opacity={opacity} />
			))}
		</svg>
	);
}

/** The thread's cloud machine, beside its model: a box, and how large it is. */
export function MachineSizePicker({
	value,
	has,
	onChange,
}: {
	value: MachineSizeId;
	/** The size of the machine the thread already has: it only grows from there. */
	has: MachineSizeId | null;
	onChange: (size: MachineSizeId) => void;
}) {
	const [open, setOpen] = useState(false);
	const { trigger, side, shift, edges } = useMenuPlace(open, 300);
	const { name, memory } = machineSize(value);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				ref={trigger}
				className="composer-select machine-select"
				data-control="machine-size"
				aria-label={`Machine size: ${name}, ${machineSpecShort(value)}`}
				title="Machine size"
			>
				<MachineBox of={value} size={18} close />
				<span>{memory / 1024} GB</span>
				<ChevronDown className="size-3" aria-hidden="true" />
			</PopoverTrigger>
			<PopoverContent
				side={side}
				align="start"
				alignOffset={shift}
				collisionPadding={edges}
				avoidCollisions={false}
				className="project-picker machine-picker"
			>
				<div
					className="project-picker-list"
					role="listbox"
					aria-label="Machine size"
				>
					{MACHINE_SIZES.map(({ id, name }) => {
						const fits = machineFits(id, has);
						return (
							<button
								key={id}
								type="button"
								role="option"
								aria-selected={id === value}
								className="project-picker-choice machine-choice"
								data-selected={id === value ? "true" : undefined}
								disabled={!fits}
								title={
									fits ? undefined : "A thread's machine can only get bigger"
								}
								onClick={() => {
									setOpen(false);
									if (id !== value) onChange(id);
								}}
							>
								<MachineBox of={id} size={32} />
								<span className="project-picker-name">
									<strong>{name}</strong>
								</span>
								<span className="machine-spec">{machineSpecShort(id)}</span>
								<Check
									size={14}
									aria-hidden="true"
									visibility={id === value ? "visible" : "hidden"}
								/>
							</button>
						);
					})}
				</div>
			</PopoverContent>
		</Popover>
	);
}
